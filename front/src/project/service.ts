// Operations on a project that combine storage and engine: importing a file, rebuilding the
// ledger from stored raw rows, profile edits, rules from Review and duplicate decisions. No DOM.
import { categorizeRow, compileRules, type CompiledRule } from "../engine/categorize";
import { decisionKey, findDuplicateGroups, findPossibleDuplicates, isCandidatePair, type DuplicateCandidate } from "../engine/duplicates";
import { diffLedger, type LedgerDiff } from "../engine/diff";
import { applyHeld, heldGroup, heldGroups, holdDifferences, isLocked, mergeLocked, releaseHeld } from "../engine/lock";
import { assignIds, ledgerRowId, storedIds } from "../engine/ids";
import { processRows, type PipelineConfig, type PipelineResult } from "../engine/pipeline";
import { readSourceRows, readTable, tableRecords, type RowProblem } from "../engine/read";
import { matchProfile, missingColumns, normalizeRow } from "../engine/profiles";
import { applyFix } from "../engine/fix";
import { withTargetId } from "../engine/targets";
import type { Fix, LedgerRow, NormalizedFields, SourceProfile, SourceRow } from "../engine/types";
import type { Project } from "../storage/project";
import { syncCategories } from "./categories";

export interface ImportSummary {
  fileName: string;
  profileId: string;
  added: number;
  /** Rows recognised as already in the project (an overlapping or repeated export). */
  alreadyImported: number;
  problems: RowProblem[];
  possibleDuplicates: DuplicateCandidate[];
}

/** Adds the profile, or replaces the stored one with the same id. */
export function saveProfile(project: Project, profile: SourceProfile): void {
  const list = project.getProfiles();
  const i = list.findIndex((p) => p.id === profile.id);
  if (i >= 0) list[i] = profile;
  else list.push(profile);
  project.setProfiles(list);
}

/**
 * The profile saved for a file is the one chosen for the next file of that kind too: a file takes the
 * first profile that matches its name (matchProfile), so this one moves ahead of the others that match.
 * The order of the rest does not change, and nothing moves when its own pattern does not match.
 */
export function preferProfile(project: Project, profileId: string, fileName: string): void {
  const list = project.getProfiles();
  const at = list.findIndex((p) => p.id === profileId);
  const mine = list[at];
  if (!mine || !matchProfile(fileName, [mine])) return;
  const first = list.indexOf(matchProfile(fileName, list)!);
  if (first === at) return;
  list.splice(at, 1);
  list.splice(first, 0, mine);
  project.setProfiles(list);
}

/** What moving a profile's imported files to another profile would do. */
interface ProfileMoveCheck {
  files: number;
  rows: number;
  /**
   * The first thing the target profile reads differently, null when every row stays the same.
   * `field` "read": the target does not read the file, or does not find a stored row in it.
   */
  differs: { file: string; field: "read" | keyof NormalizedFields; from: string; to: string } | null;
}

const FIELDS: (keyof NormalizedFields)[] = ["date", "account", "description", "info", "amount"];

/**
 * Checks that the imported files of one profile can move to another with no change to any row: the
 * target reads each file, finds every stored row in it, and gives each row the same date, account,
 * description, info and amount. The account is part of a row's content hash, so that stays too.
 */
export function checkProfileMove(project: Project, fromId: string, toId: string): ProfileMoveCheck {
  const profiles = project.getProfiles();
  const from = profiles.find((p) => p.id === fromId);
  const to = profiles.find((p) => p.id === toId);
  const files = project.getSourceFiles().filter((f) => f.profileId === fromId);
  const out: ProfileMoveCheck = { files: files.length, rows: 0, differs: null };
  if (!from || !to || fromId === toId) return { ...out, differs: { file: "", field: "read", from: "", to: "" } };
  const key = (columns: Record<string, string>) =>
    JSON.stringify(
      Object.keys(columns)
        .sort()
        .map((k) => [k, columns[k] ?? ""]),
    );
  for (const f of files) {
    const stored = project.getRawColumns(f.id);
    out.rows += stored.length;
    if (out.differs) continue;
    const unread = { file: f.name, field: "read" as const, from: "", to: "" };
    let inFile: Set<string>;
    try {
      const bytes = project.getSourceFileBytes(f.id);
      if (!bytes) throw new Error("no bytes");
      const table = readTable(f.name, bytes, to);
      if (missingColumns(table.headers, to).length > 0) throw new Error("missing columns");
      inFile = new Set(tableRecords(table).map(key));
    } catch {
      out.differs = unread;
      continue;
    }
    for (const columns of stored) {
      if (!inFile.has(key(columns))) {
        out.differs = unread;
        break;
      }
      const a = normalizeRow(columns, from);
      const b = normalizeRow(columns, to);
      const field = FIELDS.find((k) => a[k] !== b[k]);
      if (field) {
        out.differs = { file: f.name, field, from: String(a[field] ?? ""), to: String(b[field] ?? "") };
        break;
      }
    }
  }
  return out;
}

/**
 * Moves the imported files of one profile to another and deletes the first profile. Only when no row
 * changes (checkProfileMove): then the stored rows stay as they are and only their profile changes.
 * Returns false, with nothing changed, when a row would change.
 */
export function moveProfileFiles(project: Project, fromId: string, toId: string): boolean {
  if (checkProfileMove(project, fromId, toId).differs) return false;
  project.transaction(() => {
    for (const f of project.getSourceFiles()) if (f.profileId === fromId) project.setSourceFileProfile(f.id, toId);
    project.setProfiles(project.getProfiles().filter((p) => p.id !== fromId));
  });
  rebuildLedger(project);
  return true;
}

/** Reads a file with a profile and stores the file and its new rows. Does not rebuild the ledger. */
export function importFile(project: Project, fileName: string, bytes: Uint8Array, profile: SourceProfile): ImportSummary {
  saveProfile(project, profile);
  const table = readTable(fileName, bytes, profile);
  const existingRows = project.getSourceRows();
  const result = readSourceRows(fileName, table, profile, storedIds(existingRows));
  const decided = new Set(project.getDuplicateDecisions().keys());
  project.transaction(() => {
    if (result.rows.length > 0) {
      project.addRawRows(project.addSourceFile(fileName, bytes, profile.id), result.rows);
    }
  });
  return {
    fileName,
    profileId: profile.id,
    added: result.rows.length,
    alreadyImported: result.alreadyImported.length,
    problems: result.problems,
    possibleDuplicates: findPossibleDuplicates(result.rows, existingRows, decided),
  };
}

/**
 * Rows decided to be duplicates of an earlier row; they stay stored but leave the ledger.
 * A decision between two rows of one file does not count: Tuonti asked about such pairs before,
 * but two rows that differ in one file are two events, so the row left out then is back.
 */
export function droppedTxIds(project: Project, rows: readonly SourceRow[] = project.getSourceRows()): Set<string> {
  const out = new Set<string>();
  let fileOf: Map<string, string> | null = null;
  for (const [key, d] of project.getDuplicateDecisions()) {
    if (!d.startsWith("drop:")) continue;
    // a pair key is "<txId>|<txId>"; the other keys ("deleted:<txId>" and such) have a prefix
    const pair = key.includes(":") ? [] : key.split("|");
    if (pair.length === 2) {
      fileOf ??= new Map(rows.map((r) => [r.txId, r.sourceFile]));
      const a = fileOf.get(pair[0]!);
      if (a !== undefined && a === fileOf.get(pair[1]!)) continue;
    }
    out.add(d.slice(5));
  }
  return out;
}

/** Late rows the user chose to leave out of their locked month (decision key `late:<txId>`). */
function ignoredLateTxIds(project: Project): Set<string> {
  const out = new Set<string>();
  for (const key of project.getDuplicateDecisions().keys()) {
    if (key.startsWith(LATE_PREFIX)) out.add(key.slice(LATE_PREFIX.length));
  }
  return out;
}

const LATE_PREFIX = "late:";

/** Settings the pipeline runs with; a draft from a settings editor can replace any of them. */
export type SettingsDraft = Partial<Pick<PipelineConfig, "rules" | "splits" | "fixes" | "targets" | "defaultOwner">> & {
  accountOwners?: Record<string, string>;
};

/** Runs the pipeline over every stored raw row with the project's current settings (or a draft). */
export function processProject(project: Project, rows: SourceRow[] = project.getSourceRows(), draft: SettingsDraft = {}): PipelineResult {
  return processRows(rows, {
    rules: draft.rules ?? project.getRules(),
    splits: draft.splits ?? project.getSplits(),
    fixes: draft.fixes ?? project.getFixes(),
    targets: draft.targets ?? project.getTargets(),
    defaultOwner: (draft.defaultOwner ?? project.getSettings().defaultOwner) || "oma",
    accountOwners: draft.accountOwners ?? project.getSettings().accountOwners,
    excludeTxIds: droppedTxIds(project, rows),
  });
}

interface LedgerUpdate {
  result: PipelineResult;
  /** The ledger to store: locked months as stored, open months computed. */
  ledger: LedgerRow[];
  /** Computed rows in locked months that are not stored yet. */
  late: LedgerRow[];
  /** The held rows that still wait (see `ProjectSettings.held`). */
  held: Record<string, string>;
}

/** Computes the ledger the project would have now, honouring the lock. Stores nothing. */
export function computeLedger(
  project: Project,
  opts: {
    draft?: SettingsDraft;
    accept?: ReadonlySet<string>;
    rows?: SourceRow[];
    /** The held rows to keep as stored; `{}` computes every open row. Default: the project's. */
    held?: Readonly<Record<string, string>>;
    /** The stored ledger to start from, when a save changes its rows too. Default: the project's. */
    stored?: LedgerRow[];
  } = {},
): LedgerUpdate {
  const result = processProject(project, opts.rows, opts.draft);
  const { lockedThrough, held } = project.getSettings();
  const stored = opts.stored ?? project.getLedger();
  const merged = mergeLocked(stored, result.ledger, lockedThrough, {
    accept: opts.accept,
    ignore: ignoredLateTxIds(project),
  });
  const kept = applyHeld(stored, merged.ledger, result.ledger, opts.held ?? held, lockedThrough);
  return { result, ledger: kept.ledger, late: merged.late, held: kept.held };
}

/**
 * Updates the open months of the stored ledger. Locked months stay as they are. Every save of rules,
 * fixes and targets comes here, so a new name in them joins the category list here. `stored` is the
 * stored ledger with the save's own change in its rows (saveDraft): then locked months take that too.
 */
export function rebuildLedger(project: Project, stored?: LedgerRow[]): PipelineResult {
  const before = project.getLedger();
  const update = computeLedger(project, { stored });
  // only the months that change: writing the locked ones again as they are is slow with many rows
  const lockedThrough = project.getSettings().lockedThrough;
  const months = lockedThrough
    ? new Set([...before, ...update.ledger].map((r) => r.month).filter((m) => !isLocked(m, lockedThrough)))
    : undefined;
  if (stored) before.forEach((r, i) => stored[i] !== r && months?.add(r.month));
  project.transaction(() => {
    project.replaceLedger(update.ledger, months);
    // a held row that a save changed has its new values now: it waits no more
    if (Object.keys(update.held).length !== Object.keys(project.getSettings().held).length) project.setSettings({ held: update.held });
    syncCategories(project);
  });
  return update.result;
}

/** What saving a settings draft would change in the stored ledger (open months only). */
export function previewDraft(project: Project, draft: SettingsDraft): LedgerDiff {
  return diffLedger(project.getLedger(), computeLedger(project, { draft }).ledger);
}

/**
 * Saves a settings draft and updates the open months. A save that shows no preview gives `edit`: what
 * it changes in a stored row. Then a waiting row gets that change only, and the rest of its
 * difference goes on waiting. Without `edit`, a waiting row that the draft changes is freed.
 */
export function saveDraft(project: Project, draft: SettingsDraft, edit?: (r: LedgerRow) => LedgerRow): void {
  project.transaction(() => {
    const held = project.getSettings().held;
    const stored = edit && project.getLedger().map(edit);
    const waiting = new Set<string>();
    if (edit && Object.keys(held).length > 0) {
      // a rename gives a target row another id, so its group is taken after the edit
      for (const r of [...project.getLedger(), ...processProject(project).ledger]) {
        if (Object.hasOwn(held, r.rowId)) waiting.add(heldGroup(edit(r)));
      }
    }
    if (draft.rules) project.setRules(draft.rules);
    if (draft.splits) project.setSplits(draft.splits);
    if (draft.fixes) project.setFixes(draft.fixes);
    if (draft.targets) project.setTargets(draft.targets);
    if (draft.defaultOwner !== undefined) project.setSettings({ defaultOwner: draft.defaultOwner });
    if (draft.accountOwners !== undefined) project.setSettings({ accountOwners: draft.accountOwners });
    if (stored && waiting.size > 0) project.setSettings({ held: holdDifferences(stored, processProject(project).ledger, waiting) });
    rebuildLedger(project, stored);
  });
}

/**
 * Moves the lock, and changes no row. A month that opens keeps its rows: the rows that the current
 * settings would change are held, until `recalcOpen` (after a review). A month that is locked keeps
 * its rows as they are, the held ones too.
 */
export function setLock(project: Project, month: string): void {
  const before = project.getSettings();
  const opens = before.lockedThrough !== "" && (month === "" || month < before.lockedThrough);
  let held = before.held;
  if (opens) {
    const stored = project.getLedger();
    const computed = processProject(project).ledger;
    const opened = [...stored, ...computed].filter((r) => isLocked(r.month, before.lockedThrough) && !isLocked(r.month, month));
    held = { ...held, ...holdDifferences(stored, computed, new Set(opened.map(heldGroup))) };
  }
  project.transaction(() => {
    project.setSettings({ lockedThrough: month, held });
    rebuildLedger(project);
  });
}

/** What `recalcOpen` would change: the open months' rows that differ from what the current settings give. */
export function previewRecalc(project: Project): LedgerDiff {
  return diffLedger(project.getLedger(), computeLedger(project, { held: {} }).ledger);
}

/** Brings every row of the open months up to date with the current settings: no row waits after it. */
export function recalcOpen(project: Project): void {
  project.transaction(() => {
    project.setSettings({ held: {} });
    rebuildLedger(project);
  });
}

/** Adds late rows of these transactions to their locked months. */
export function acceptLate(project: Project, txIds: ReadonlySet<string>): void {
  project.replaceLedger(computeLedger(project, { accept: txIds }).ledger);
}

/** Leaves late rows out of their locked months; they stay stored and come back if the month is unlocked. */
export function ignoreLate(project: Project, txIds: Iterable<string>): void {
  project.transaction(() => {
    for (const tx of txIds) project.setDuplicateDecision(LATE_PREFIX + tx, "ignore");
  });
}

/** Read options decide which columns a file has; changing them needs the stored files re-read. */
function readOptionsChanged(a: SourceProfile, b: SourceProfile): boolean {
  return (
    a.encoding !== b.encoding ||
    a.delimiter !== b.delimiter ||
    a.skipRows !== b.skipRows ||
    a.sheet !== b.sheet ||
    (a.preprocessor ?? "") !== (b.preprocessor ?? "")
  );
}

interface ProfileUpdate {
  /** Files re-read from their stored bytes because the read options changed. */
  reread: number;
  /** Fixes whose transaction no longer exists after the re-read. */
  orphanedFixes: number;
}

/**
 * Saves an edited profile. Mapping changes, a new account name among them, only re-derive fields from
 * the stored columns, and the rows keep their ids. When read options change, the files of this profile
 * are re-read from their stored bytes in import order: a row that reads the same stays with its id, and a
 * row that two of the files share is there once. Then the ledger is rebuilt. The save shows no preview, so
 * after a mapping change a row that waited goes on waiting, now for this change too.
 */
export function updateProfile(project: Project, profile: SourceProfile): ProfileUpdate {
  const before = project.getProfiles().find((p) => p.id === profile.id);
  let reread = 0;
  project.transaction(() => {
    saveProfile(project, profile);
    if (before && (before.account !== profile.account || (before.accountColumn ?? "") !== (profile.accountColumn ?? ""))) {
      // numbered over the whole project: another profile can have the same row under the new name, and both stay
      const rows = project.getSourceRows();
      const ids = assignIds(
        rows.map((r) => ({ account: r.fields.account, columns: r.columns })),
        new Map(),
      );
      project.setContentHashes(rows.map((r, i) => ({ txId: r.txId, contentHash: ids[i]!.hash, occurrence: ids[i]!.occurrence })));
    }
    if (before && readOptionsChanged(before, profile)) {
      const files = project.getSourceFiles().filter((f) => f.profileId === profile.id);
      const stored = project.getSourceRows();
      for (const f of files) project.deleteRawRows(f.id);
      const others = project.getSourceRows();
      const kept = new Set(others.map((r) => r.txId));
      const own = new Map(stored.filter((r) => !kept.has(r.txId)).map((r) => [r.txId, r]));
      // the profile's own rows first: a row it had stays its row, also when another profile has the same
      const existing = storedIds([...own.values(), ...others]);
      for (const f of files) {
        const bytes = project.getSourceFileBytes(f.id);
        if (!bytes) continue;
        const read = readSourceRows(f.name, readTable(f.name, bytes, profile), profile, existing);
        const fresh = new Map(read.rows.map((r) => [r.txId, r]));
        const back: SourceRow[] = [];
        for (const txId of read.txIds) {
          const row = fresh.get(txId) ?? own.get(txId);
          if (row) back.push(row);
          own.delete(txId);
        }
        project.addRawRows(f.id, back);
        storedIds(read.rows, existing);
        reread++;
      }
    } else {
      const waiting = heldGroups(project.getSettings().held);
      if (waiting.size > 0) project.setSettings({ held: holdDifferences(project.getLedger(), processProject(project).ledger, waiting) });
    }
  });
  const result = rebuildLedger(project);
  return { reread, orphanedFixes: result.failedFixes.length };
}

export interface ReviewData {
  /** Uncategorised rows in open months (locked months change only by unlocking or refreshing). */
  uncategorized: SourceRow[];
  /** Source rows dated in a locked month that the stored ledger does not have yet. */
  late: SourceRow[];
  /** The ledger rows those source rows would give: what each one is categorised as. */
  lateLedger: LedgerRow[];
  invalid: SourceRow[];
  duplicateGroups: SourceRow[][];
  failedFixes: Fix[];
}

export function reviewData(project: Project): ReviewData {
  const rows = project.getSourceRows();
  const { result, late } = computeLedger(project, { rows });
  const lockedThrough = project.getSettings().lockedThrough;
  const decided = new Set(project.getDuplicateDecisions().keys());
  const lateTx = new Set(late.map((r) => r.txId));
  // a row that waits after its month was opened keeps its stored classification: it is not
  // uncategorised until "Laske uudelleen" has put the current rules on it
  const held = project.getSettings().held;
  const keepsClass = new Set<string>();
  if (Object.keys(held).length > 0) {
    for (const r of project.getLedger()) if (r.class !== "" && Object.hasOwn(held, r.rowId)) keepsClass.add(r.txId);
  }
  return {
    uncategorized: result.uncategorized.filter(
      (r) => !isLocked((r.fields.date ?? "").slice(0, 7), lockedThrough) && !keepsClass.has(r.txId),
    ),
    late: rows.filter((r) => lateTx.has(r.txId)),
    lateLedger: late,
    invalid: result.invalid,
    duplicateGroups: findDuplicateGroups(rows, decided),
    failedFixes: result.failedFixes,
  };
}

/** Lets the rows of these transactions wait no more: the user has decided about them. */
export function freeHeld(project: Project, txIds: Iterable<string>): void {
  const held = project.getSettings().held;
  const next = releaseHeld(held, new Set(txIds));
  if (Object.keys(next).length !== Object.keys(held).length) project.setSettings({ held: next });
}

/** The transactions with a stored row in a locked month. A profile edit can date their source row in an open one. */
function lockedTxIds(project: Project): Set<string> {
  const lockedThrough = project.getSettings().lockedThrough;
  return new Set(
    project
      .getLedger()
      .filter((r) => r.txId !== "" && isLocked(r.month, lockedThrough))
      .map((r) => r.txId),
  );
}

/**
 * Leaves unreadable rows out for good (a broken value in the source file). They stay stored, like
 * dropped duplicates, but no longer show as rows to check.
 */
export function dropInvalid(project: Project, txIds: Iterable<string>): void {
  const ids = [...txIds];
  project.transaction(() => {
    for (const tx of ids) project.setDuplicateDecision(`invalid:${tx}`, `drop:${tx}`);
    freeHeld(project, ids);
  });
  rebuildLedger(project);
}

/**
 * Gives every account an explicit owner: an account not listed yet gets the one chosen for it, or
 * the default owner (who owns its rows today, so nothing changes). After this, changing the default
 * owner moves no rows. Returns the accounts added. Rebuild the ledger when a chosen owner differs.
 */
export function ensureAccountOwners(
  project: Project,
  chosen: Record<string, string> = {},
  rows: SourceRow[] = project.getSourceRows(),
): string[] {
  const s = project.getSettings();
  const owners = { ...s.accountOwners };
  const added: string[] = [];
  for (const account of new Set(rows.map((r) => r.fields.account))) {
    if (!account || owners[account]) continue;
    owners[account] = chosen[account] || s.defaultOwner || "oma";
    added.push(account);
  }
  if (added.length) project.setSettings({ accountOwners: owners });
  return added;
}

/** Accounts in the rows that have no owner yet (new accounts in a file being imported). */
export function accountsWithoutOwner(project: Project, rows: SourceRow[]): string[] {
  const owners = project.getSettings().accountOwners;
  return [...new Set(rows.map((r) => r.fields.account))].filter((a) => a && !owners[a]).sort();
}

const DELETED_PREFIX = "deleted:";

/**
 * Deletes a transaction from the reports: it stays stored (so a re-import does not bring it back,
 * and it can be restored) but leaves the ledger, like a dropped duplicate. Not in a locked month:
 * returns false and changes nothing.
 */
export function deleteTransaction(project: Project, txId: string): boolean {
  const month = (project.getSourceRows().find((r) => r.txId === txId)?.fields.date ?? "").slice(0, 7);
  if (isLocked(month, project.getSettings().lockedThrough) || lockedTxIds(project).has(txId)) return false;
  project.setDuplicateDecision(DELETED_PREFIX + txId, `drop:${txId}`);
  freeHeld(project, [txId]);
  rebuildLedger(project);
  return true;
}

/** Brings a deleted transaction back. */
export function restoreTransaction(project: Project, txId: string): void {
  project.removeDuplicateDecision(DELETED_PREFIX + txId);
  rebuildLedger(project);
}

/** The transactions deleted by hand, newest date first. */
export function deletedTransactions(project: Project): SourceRow[] {
  const ids = new Set(
    [...project.getDuplicateDecisions().keys()].filter((k) => k.startsWith(DELETED_PREFIX)).map((k) => k.slice(DELETED_PREFIX.length)),
  );
  return project
    .getSourceRows()
    .filter((r) => ids.has(r.txId))
    .sort((a, b) => (b.fields.date ?? "").localeCompare(a.fields.date ?? ""));
}

/** The row of a group of possible duplicates that "Leave out the newer one" drops: of the file imported last. */
export function newerRow(project: Project, group: SourceRow[]): SourceRow {
  // the stored rows are in the order of their files; a file name does not tell, as a bank can use one for every export
  const place = new Map(project.getSourceRows().map((r, i) => [r.txId, i]));
  const at = (r: SourceRow) => place.get(r.txId) ?? -1;
  return group.reduce((newest, r) => (at(r) > at(newest) ? r : newest));
}

/**
 * Records decisions for a group of possible duplicates: every row in `drop` leaves the ledger,
 * every other pair in the group is marked as distinct rows.
 */
export function decideDuplicates(project: Project, group: SourceRow[], drop: ReadonlySet<string>): void {
  project.transaction(() => {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        if (!isCandidatePair(a, b)) continue;
        const dropped = drop.has(b.txId) ? b.txId : drop.has(a.txId) ? a.txId : null;
        project.setDuplicateDecision(decisionKey(a.txId, b.txId), dropped ? `drop:${dropped}` : "keep");
      }
    }
    freeHeld(project, drop);
  });
  rebuildLedger(project);
}

export function deleteFix(project: Project, fixId: string): void {
  project.setFixes(project.getFixes().filter((f) => f.id !== fixId));
  rebuildLedger(project);
}

/** The values a fix can change on one transaction. */
export interface FixValues {
  date: string;
  description: string;
  info: string;
  /** Only for a transaction that is not shared between members (a fix sets every row's amount). */
  amount?: number;
  class: string;
  category: string;
  subCategory: string;
}

/** The fields of a fix that are text. */
const TEXT_FIELDS = ["date", "description", "info", "class", "category", "subCategory"] as const;
const CLASS_FIELDS = ["class", "category", "subCategory"] as const;

/** A transaction's values before any fix: the source fields and the class its rules give. */
export function originalValues(row: SourceRow, rules: CompiledRule[]): FixValues {
  const f = row.fields;
  const amount = f.amount ?? 0;
  const cat = categorizeRow(rules, { ...f, amount });
  return {
    date: f.date ?? "",
    description: f.description,
    info: f.info,
    amount,
    class: cat?.class ?? "",
    category: cat?.category ?? "",
    subCategory: cat?.subCategory ?? "",
  };
}

/** Compiled rules for `originalValues`. */
export function compiledRules(project: Project): CompiledRule[] {
  return compileRules(project.getRules());
}

/**
 * The fix that turns `original` into `wanted`: only the fields that differ. Null when nothing
 * differs. An empty value keeps the original (a fix cannot blank a field). Class and categories
 * compare without case; description and info as written.
 */
export function fixFromValues(id: string, txId: string, original: FixValues, wanted: FixValues, owner?: string): Fix | null {
  const fix: Fix = { id, txId, ...(owner ? { owner } : {}) };
  for (const k of TEXT_FIELDS) {
    const v = wanted[k].trim();
    const o = original[k].trim();
    const same = k === "description" || k === "info" ? v === o : v.toLowerCase() === o.toLowerCase();
    if (v !== "" && !same) fix[k] = v;
  }
  if (
    wanted.amount !== undefined &&
    Number.isFinite(wanted.amount) &&
    Math.round(wanted.amount * 100) !== Math.round((original.amount ?? 0) * 100)
  ) {
    fix.amount = wanted.amount;
  }
  return Object.keys(fix).length > (owner ? 3 : 2) ? fix : null;
}

/** True when the transaction has a row that waits for the review of "Laske uudelleen". */
export function isWaiting(project: Project, txId: string): boolean {
  return heldGroups(project.getSettings().held).has(txId);
}

/**
 * True when a fix can set the row's amount. A fix gives its amount to every member's row, so not when
 * the row is shared, nor when it waits for a split: accepting that would give each member the whole amount.
 */
export function canFixAmount(project: Project, row: LedgerRow): boolean {
  if (row.split) return false;
  if (!isWaiting(project, row.txId)) return true;
  const source = project.getSourceRows().filter((r) => r.txId === row.txId);
  return !processProject(project, source).ledger.some((r) => r.txId === row.txId && r.split);
}

/**
 * The fix of a waiting transaction: its old fix, and the fields where `wanted` differs from the
 * stored row. A field the user did not change is not in it: it keeps waiting, so neither this fix
 * nor its removal changes it without a review. The class, category and subcategory go together, so
 * a later review cannot pair the new category with another class. `set`: fields the user gave a value,
 * kept also when the stored row has the same. An empty field takes the old fix's value away.
 */
export function fixOnWaiting(
  id: string,
  row: LedgerRow,
  old: Fix | undefined,
  wanted: FixValues,
  set: readonly (typeof TEXT_FIELDS)[number][] = [],
): Fix | null {
  const base: Fix = { ...(old ?? { id, txId: row.txId }) };
  for (const k of TEXT_FIELDS) if (wanted[k].trim() === "") delete base[k];
  const edits = fixFromValues(base.id, row.txId, row, wanted, base.owner);
  const fix: Fix = { ...base, ...edits };
  const reclassified = edits !== null && CLASS_FIELDS.some((k) => edits[k] !== undefined);
  for (const k of [...set, ...(reclassified ? CLASS_FIELDS : [])]) if (wanted[k].trim() !== "") fix[k] = wanted[k].trim();
  return Object.keys(fix).length > (fix.owner ? 3 : 2) ? fix : null;
}

/** A stored row after its transaction's fix changed: what the old fix set is as in the source, then the new fix applies. */
function refixedRow(r: LedgerRow, old: Fix | undefined, fix: Fix | null, original: FixValues): LedgerRow {
  const owner = (fix ?? old)?.owner;
  if (owner && owner !== r.owner) return r;
  // the rule of a waiting row is not known without its fix
  const row = { ...r, ruleId: "" };
  for (const k of TEXT_FIELDS) if (old?.[k] !== undefined) row[k] = original[k];
  if (old?.amount !== undefined) row.amount = (original.amount ?? 0) * r.share;
  row.month = row.date.slice(0, 7);
  return fix ? applyFix(row, fix) : row;
}

/** The next free numeric fix id. */
export function nextFixId(fixes: Fix[]): string {
  return String(fixes.reduce((m, f) => (/^\d+$/.test(f.id) ? Math.max(m, Number(f.id)) : m), 0) + 1);
}

/**
 * Sets the field fix of one transaction (replacing its old one in place), or removes it when
 * `fix` is null; then updates the open months. A split fix of the transaction stays. Returns the
 * ids that touch a locked month; then nothing is saved. A waiting row gets this change and goes on
 * waiting for the rest.
 */
export function setTransactionFix(project: Project, txId: string, fix: Fix | null): string[] {
  const list = project.getFixes();
  const i = list.findIndex((f) => f.txId === txId && !f.parts);
  const next = list.filter((_, j) => j !== i);
  if (fix) next.splice(i >= 0 ? i : next.length, 0, fix);
  const locked = lockedFixChanges(project, next);
  if (locked.length) return locked;
  const row = project.getSourceRows().find((r) => r.txId === txId);
  const original = row && originalValues(row, compiledRules(project));
  saveDraft(project, { fixes: next }, (r) => (r.txId === txId && original ? refixedRow(r, list[i], fix, original) : r));
  return [];
}

/** What a bulk edit sets on each chosen transaction; a field left out stays as it is. */
interface BulkChange {
  description?: string;
  /** With a class, the category and subcategory are set too. */
  class?: string;
  category?: string;
  subCategory?: string;
}

export interface BulkResult {
  changed: number;
  /** Left as they are: in a locked month. */
  locked: number;
  /** Left as they are: with a split fix, or with no source row. */
  other: number;
  /**
   * The subcategories that stayed on changed rows when a new class and category came without one: a
   * fix cannot blank a field, so the row keeps the one it had.
   */
  keptSubCategories: string[];
}

/**
 * Sets the same values on many transactions, as one field fix each (a transaction's old field fix
 * is kept and gets the new values). A field left out stays as the row has it, also on a waiting row.
 * Saves once.
 */
export function bulkFix(project: Project, txIds: readonly string[], change: BulkChange): BulkResult {
  const lockedThrough = project.getSettings().lockedThrough;
  const wantedIds = new Set(txIds);
  const rows = new Map(
    project
      .getSourceRows()
      .filter((r) => wantedIds.has(r.txId))
      .map((r) => [r.txId, r]),
  );
  const rules = compiledRules(project);
  const lockedTx = lockedTxIds(project);
  const waiting = heldGroups(project.getSettings().held);
  const storedRow = new Map<string, LedgerRow>();
  for (const r of project.getLedger()) if (waiting.has(r.txId) && !storedRow.has(r.txId)) storedRow.set(r.txId, r);
  const set = [...(change.description ? (["description"] as const) : []), ...(change.class ? CLASS_FIELDS : [])];
  const next = [...project.getFixes()];
  const edits = new Map<string, (r: LedgerRow) => LedgerRow>();
  let locked = 0;
  let other = 0;
  for (const txId of wantedIds) {
    const row = rows.get(txId);
    const i = next.findIndex((f) => f.txId === txId && !f.parts);
    const old = i >= 0 ? next[i] : undefined;
    const month = (old?.date ?? row?.fields.date ?? "").slice(0, 7);
    if (!row || next.some((f) => f.txId === txId && f.parts)) {
      other++;
      continue;
    }
    if (isLocked(month, lockedThrough) || isLocked((row.fields.date ?? "").slice(0, 7), lockedThrough) || lockedTx.has(txId)) {
      locked++;
      continue;
    }
    const orig = originalValues(row, rules);
    const stored = storedRow.get(txId);
    const now: FixValues = stored
      ? { ...stored, amount: undefined }
      : {
          date: old?.date ?? orig.date,
          description: old?.description ?? orig.description,
          info: old?.info ?? orig.info,
          amount: old?.amount,
          class: old?.class ?? orig.class,
          category: old?.category ?? orig.category,
          subCategory: old?.subCategory ?? orig.subCategory,
        };
    const wanted: FixValues = {
      ...now,
      ...(change.description ? { description: change.description } : {}),
      ...(change.class ? { class: change.class, category: change.category ?? "", subCategory: change.subCategory ?? "" } : {}),
    };
    const id = old?.id ?? nextFixId(next);
    const fix = stored ? fixOnWaiting(id, stored, old, wanted, set) : fixFromValues(id, txId, orig, wanted, old?.owner);
    if (JSON.stringify(fix) === JSON.stringify(old ?? null)) continue;
    if (i >= 0) next.splice(i, 1, ...(fix ? [fix] : []));
    else if (fix) next.push(fix);
    edits.set(txId, (r) => refixedRow(r, old, fix, orig));
  }
  if (edits.size > 0) saveDraft(project, { fixes: next }, (r) => edits.get(r.txId)?.(r) ?? r);
  const kept = new Set<string>();
  if (change.class && !change.subCategory) {
    for (const r of project.getLedger()) if (r.subCategory && edits.has(r.txId)) kept.add(r.subCategory);
  }
  return { changed: edits.size, locked, other, keptSubCategories: [...kept].sort((a, b) => a.localeCompare(b)) };
}

/**
 * Ids of fixes in the draft that are new, changed or removed and touch a locked month (through
 * their transaction's date, its stored row or the date they set), as drafted or as stored. Those need the month unlocked first.
 */
export function lockedFixChanges(project: Project, draft: Fix[]): string[] {
  const lockedThrough = project.getSettings().lockedThrough;
  if (lockedThrough === "") return [];
  const txMonth = new Map(project.getSourceRows().map((r) => [r.txId, (r.fields.date ?? "").slice(0, 7)]));
  const lockedTx = lockedTxIds(project);
  const touchesLock = (f: Fix) =>
    lockedTx.has(f.txId) ||
    isLocked(txMonth.get(f.txId) ?? "", lockedThrough) ||
    (f.date !== undefined && isLocked(f.date.slice(0, 7), lockedThrough));
  const stored = project.getFixes();
  const before = new Map(stored.map((f) => [f.id, f]));
  const after = new Set(draft.map((f) => f.id));
  const out: string[] = [];
  for (const f of draft) {
    const old = before.get(f.id);
    if (JSON.stringify(old) !== JSON.stringify(f) && (touchesLock(f) || (old && touchesLock(old)))) out.push(f.id);
  }
  for (const f of stored) if (!after.has(f.id) && touchesLock(f)) out.push(f.id);
  return out;
}

/**
 * The draft's fixes with every change that touches a locked month taken back to the stored fix (a
 * new one left out, a removed one put back). `kept` has the ids of those fixes.
 */
export function withoutLockedFixChanges(project: Project, draft: Fix[]): { fixes: Fix[]; kept: string[] } {
  const kept = lockedFixChanges(project, draft);
  if (kept.length === 0) return { fixes: draft, kept };
  const stored = new Map(project.getFixes().map((f) => [f.id, f]));
  const back = new Set(kept);
  const fixes = draft.flatMap((f) => (back.has(f.id) ? (stored.has(f.id) ? [stored.get(f.id)!] : []) : [f]));
  const have = new Set(fixes.map((f) => f.id));
  for (const f of stored.values()) if (back.has(f.id) && !have.has(f.id)) fixes.push(f);
  return { fixes, kept };
}

/** Every member name the project uses: the default member and the members of splits, targets, fixes and rows. */
export function members(project: Project): string[] {
  const s = project.getSettings();
  const names = [
    s.defaultOwner,
    ...s.members,
    ...Object.values(s.accountOwners),
    ...project.getSplits().map((x) => x.owner),
    ...project.getTargets().map((x) => x.owner),
    ...project.getFixes().flatMap((f) => [f.owner ?? "", ...(f.parts ?? []).map((p) => p.owner ?? "")]),
    ...project.getLedgerOwners(),
  ];
  return [...new Set(names.filter(Boolean))].sort((a, b) => (a === s.defaultOwner ? -1 : b === s.defaultOwner ? 1 : a.localeCompare(b)));
}

/** Makes a member the default one. Every account gets its owner of today first, so no row moves. */
export function makeDefaultMember(project: Project, name: string): void {
  project.transaction(() => {
    ensureAccountOwners(project);
    saveDraft(project, { defaultOwner: name });
  });
}

/** Renames a member in splits, targets, fixes, the default member and the waiting rows, then updates the open months. */
export function renameMember(project: Project, from: string, to: string): void {
  const name = to.trim();
  if (!name || name === from) return;
  const rn = (o: string) => (o === from ? name : o);
  const lockedThrough = project.getSettings().lockedThrough;
  project.setSettings({ members: project.getSettings().members.map(rn) });
  saveDraft(
    project,
    {
      splits: project.getSplits().map((x) => ({ ...x, owner: rn(x.owner) })),
      targets: project.getTargets().map((x) => ({ ...x, owner: rn(x.owner) })),
      fixes: project.getFixes().map((f) => ({
        ...f,
        ...(f.owner === undefined ? {} : { owner: rn(f.owner) }),
        ...(f.parts ? { parts: f.parts.map((p) => (p.owner === undefined ? p : { ...p, owner: rn(p.owner) })) } : {}),
      })),
      defaultOwner: rn(project.getSettings().defaultOwner),
      accountOwners: Object.fromEntries(Object.entries(project.getSettings().accountOwners).map(([a, o]) => [a, rn(o)])),
    },
    (r) => (isLocked(r.month, lockedThrough) ? r : withOwner(r, from, name)),
  );
}

/** A ledger row whose member is renamed, with the row id the new name gives it (ledgerRowId, targetRowId). */
function withOwner(r: LedgerRow, from: string, name: string): LedgerRow {
  const id = ledgerRowId(r.txId, from, true);
  const rowId = r.rowId === id || r.rowId.startsWith(`${id}#`) ? ledgerRowId(r.txId, name, true) + r.rowId.slice(id.length) : r.rowId;
  if (r.owner !== from) return rowId === r.rowId ? r : { ...r, rowId };
  const out = { ...r, rowId, owner: name };
  return r.rowType === "Target" ? withTargetId(out) : out;
}
