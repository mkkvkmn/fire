// A staged import: files the user dropped, read with their file profiles and previewed against the
// project, but not written to it until commit(). Korjaukset made for staged rows wait here too, so a
// cancelled import leaves nothing behind. No DOM.
import { foreignCurrencies, type ForeignCurrency } from "../engine/currency";
import { decisionKey, findPossibleDuplicates, type DuplicateCandidate } from "../engine/duplicates";
import { storedIds } from "../engine/ids";
import { isLocked } from "../engine/lock";
import { matchProfile } from "../engine/profiles";
import { isUnreadable, readSourceRows, readTable, type RowProblem } from "../engine/read";
import type { Fix, LedgerRow, SourceProfile, SourceRow } from "../engine/types";
import type { Project } from "../storage/project";
import {
  acceptLate,
  computeLedger,
  droppedTxIds,
  ensureAccountOwners,
  freeHeld,
  importFile,
  ignoreLate,
  preferProfile,
  rebuildLedger,
  saveProfile,
  updateProfile,
} from "./service";

interface StagedFile {
  key: number;
  name: string;
  bytes: Uint8Array;
  /** File profile id, "" while no profile is chosen. */
  profileId: string;
  /** True when the profile was matched from the file name (not chosen by hand). */
  recognised: boolean;
  /** New rows the file would add. */
  rows: SourceRow[];
  /** Rows the project already has (an overlapping export); they are skipped. */
  already: number;
  /** Those rows, with the ids the project has them under: Luokittelu lists them beside the new ones. */
  alreadyRows: SourceRow[];
  /** Rows an earlier staged file has too (not the project): the first file brings them, this one skips them. */
  overlap: number;
  problems: RowProblem[];
  /** Rows kept and dropped when the file is over the row limit, null otherwise. */
  cut: { kept: number; dropped: number } | null;
  /** New rows that a currency column marks as another currency than the euro, per currency. */
  foreign: ForeignCurrency[];
  /** Reading error with the chosen profile, "" when the file reads. */
  error: string;
}

export interface StagedPreview {
  /** Ledger rows of the staged transactions as they would be imported. */
  rows: LedgerRow[];
  /** Staged rows no luokittelusääntö matches. */
  uncategorized: SourceRow[];
  /** Staged rows dated in a locked month. */
  late: SourceRow[];
  /** Staged rows that look like a row already in the project. */
  duplicates: DuplicateCandidate[];
}

/** What reading a file fills in, before it is read. */
const notRead = () =>
  ({ rows: [], already: 0, alreadyRows: [], overlap: 0, problems: [], cut: null, foreign: [], error: "" }) satisfies Partial<StagedFile>;

export class Staging {
  files: StagedFile[] = [];
  /** Korjaukset for staged rows, saved with commit(). */
  fixes: Fix[] = [];
  /** Possible duplicates to import anyway (tx ids). Others are left out. */
  keepDuplicates = new Set<string>();
  /** Late rows (tx ids) to leave out of their locked month. Others are added. */
  skipLate = new Set<string>();
  /** The project's rowsVersion when the files were last read: reading again gives the same rows. */
  readFor = -1;
  private nextKey = 1;

  get empty(): boolean {
    return this.files.length === 0;
  }

  /**
   * Adds files and matches each to a file profile by its name. A file with the name of a staged file
   * takes its place (a corrected copy of it), with the file profile chosen for the first one.
   */
  add(project: Project, files: { name: string; bytes: Uint8Array }[]): void {
    const profiles = project.getProfiles();
    const replaced: SourceRow[] = [];
    for (const f of files) {
      const at = this.files.findIndex((x) => x.name === f.name);
      const old = at >= 0 ? this.files[at]! : null;
      if (old) {
        replaced.push(...old.rows);
        this.files[at] = { ...old, key: this.nextKey++, bytes: f.bytes };
        continue;
      }
      const match = matchProfile(f.name, profiles);
      this.files.push({
        key: this.nextKey++,
        name: f.name,
        bytes: f.bytes,
        profileId: match?.id ?? "",
        recognised: Boolean(match),
        ...notRead(),
      });
    }
    this.read(project);
    // a korjaus made for a row of a replaced file stays only when the new copy has that row too
    if (replaced.length > 0) {
      const now = new Set(this.files.flatMap((f) => f.rows.map((r) => r.txId)));
      const gone = new Set(replaced.map((r) => r.txId).filter((id) => !now.has(id)));
      this.fixes = this.fixes.filter((x) => !gone.has(x.txId));
    }
  }

  remove(project: Project, key: number): void {
    const gone = this.files.find((f) => f.key === key);
    this.files = this.files.filter((f) => f.key !== key);
    if (gone) {
      const ids = new Set(gone.rows.map((r) => r.txId));
      this.fixes = this.fixes.filter((x) => !ids.has(x.txId));
    }
    this.read(project);
  }

  /** Sets the file profile of one file (the profile itself is saved to the project by the caller). */
  setProfile(project: Project, key: number, profileId: string): void {
    const f = this.files.find((x) => x.key === key);
    if (!f) return;
    f.profileId = profileId;
    f.recognised = false;
    this.read(project);
  }

  /**
   * Saves the file profile the user made or picked for one file and reads the file with it. It is
   * also the next choice for files like this (preferProfile), and it takes the other staged files
   * that had no profile and match it.
   */
  useProfile(project: Project, key: number, profile: SourceProfile): void {
    const file = this.files.find((x) => x.key === key);
    if (!file) return;
    const exists = project.getProfiles().some((p) => p.id === profile.id);
    const used = project.getSourceFiles().some((f) => f.profileId === profile.id);
    if (exists && used) updateProfile(project, profile);
    else saveProfile(project, profile);
    preferProfile(project, profile.id, file.name);
    this.setProfile(project, key, profile.id);
    for (const f of this.files) {
      if (f.profileId === "" && matchProfile(f.name, [profile])) this.setProfile(project, f.key, profile.id);
    }
  }

  /** Re-reads every staged file in order, so occurrence numbers match what commit() will store. */
  read(project: Project): void {
    this.readFor = project.rowsVersion;
    const profiles = new Map(project.getProfiles().map((p) => [p.id, p]));
    const stored = project.getSourceRows();
    // what the project alone has: a row an earlier staged file brings is not "already in the project"
    const inProject = new Set(stored.map((r) => r.txId));
    const existing = storedIds(stored);
    for (const f of this.files) {
      Object.assign(f, notRead());
      let profile = profiles.get(f.profileId);
      if (!profile) {
        // no profile yet, or its profile was deleted in Asetukset: the file takes the saved profile
        // that knows its name now, else it waits for one
        profile = matchProfile(f.name, [...profiles.values()]);
        f.profileId = profile?.id ?? "";
        f.recognised = Boolean(profile);
      }
      if (!profile) continue;
      try {
        const table = readTable(f.name, f.bytes, profile);
        f.cut = table.cut ?? null;
        const res = readSourceRows(f.name, table, profile, existing);
        f.rows = res.rows;
        f.alreadyRows = res.alreadyImported.filter((r) => inProject.has(r.txId));
        f.already = f.alreadyRows.length;
        f.overlap = res.alreadyImported.length - f.already;
        f.problems = res.problems;
        f.foreign = foreignCurrencies(res.rows, profile);
        storedIds(res.rows, existing);
      } catch (e) {
        f.error = e instanceof Error ? e.message : String(e);
      }
    }
  }

  /** Files that cannot be imported yet: no file profile, or it does not read the file. */
  openFiles(): StagedFile[] {
    return this.files.filter((f) => f.profileId === "" || f.error !== "");
  }

  readyFiles(): StagedFile[] {
    return this.files.filter((f) => f.profileId !== "" && f.error === "");
  }

  stagedRows(): SourceRow[] {
    return this.readyFiles().flatMap((f) => f.rows);
  }

  /** New rows whose date or amount does not read: commit() would store them, but they reach no report. */
  unreadableRows(): SourceRow[] {
    return this.stagedRows().filter((r) => isUnreadable(r.fields));
  }

  /**
   * Unreadable rows the project has from a file that is staged again under the same name and no
   * longer holds them: the corrected file replaces them, so commit() leaves them out (tx ids).
   */
  supersededInvalid(project: Project): string[] {
    const still = new Map(this.readyFiles().map((f) => [f.name, new Set(f.alreadyRows.map((r) => r.txId))]));
    if (still.size === 0) return [];
    const dropped = droppedTxIds(project);
    return project
      .getSourceRows()
      .filter((r) => isUnreadable(r.fields) && !dropped.has(r.txId))
      .filter((r) => still.has(r.sourceFile) && !still.get(r.sourceFile)!.has(r.txId))
      .map((r) => r.txId);
  }

  /** Rows of the staged files that the project already has. */
  alreadyRows(): SourceRow[] {
    return this.readyFiles().flatMap((f) => f.alreadyRows);
  }

  /** How the staged rows would look in the ledger with the project's settings and staged fixes. */
  preview(project: Project): StagedPreview {
    const staged = this.stagedRows();
    if (staged.length === 0) return { rows: [], uncategorized: [], late: [], duplicates: [] };
    const ids = new Set(staged.map((r) => r.txId));
    const existing = project.getSourceRows();
    const { result } = computeLedger(project, {
      rows: [...existing, ...staged],
      draft: { fixes: [...project.getFixes(), ...this.fixes] },
    });
    const lockedThrough = project.getSettings().lockedThrough;
    const decided = new Set(project.getDuplicateDecisions().keys());
    return {
      rows: result.ledger.filter((r) => ids.has(r.txId)),
      uncategorized: result.uncategorized.filter((r) => ids.has(r.txId)),
      late: staged.filter((r) => r.fields.date !== null && isLocked(r.fields.date.slice(0, 7), lockedThrough)),
      duplicates: findPossibleDuplicates(staged, existing, decided),
    };
  }

  /** Adds or replaces a staged korjaus (same id). */
  setFix(fix: Fix): void {
    this.fixes = [...this.fixes.filter((f) => f.id !== fix.id), fix];
  }

  removeFix(id: string): void {
    this.fixes = this.fixes.filter((f) => f.id !== id);
  }

  /** Owners chosen for accounts that are new in the staged files (account -> member). */
  accountOwners: Record<string, string> = {};

  /**
   * Writes the staged files to the project with the staged korjaukset and decisions, then clears
   * the stage. Returns the number of rows added to the ledger.
   */
  commit(project: Project): CommitResult {
    const profiles = new Map(project.getProfiles().map((p) => [p.id, p]));
    const preview = this.preview(project);
    const superseded = this.supersededInvalid(project);
    const out: CommitResult = { files: 0, rows: 0, fixes: this.fixes.length, late: 0, duplicatesLeftOut: 0 };
    project.transaction(() => {
      for (const f of this.readyFiles()) {
        const profile = profiles.get(f.profileId) as SourceProfile;
        const s = importFile(project, f.name, f.bytes, profile);
        out.files++;
        // Rows whose date or amount does not read are stored but not in the ledger.
        out.rows += s.added - s.problems.length;
      }
      // the same decision as "Jätä pois" in Tarkistukset
      for (const tx of superseded) project.setDuplicateDecision(`invalid:${tx}`, `drop:${tx}`);
      freeHeld(project, superseded);
      if (this.fixes.length > 0) project.setFixes([...project.getFixes(), ...this.fixes]);
      // every new account gets an owner: the one chosen in Tarkistukset, else the default owner
      ensureAccountOwners(project, this.accountOwners);
      for (const d of preview.duplicates) {
        if (this.keepDuplicates.has(d.newRow.txId)) {
          for (const e of d.existing) project.setDuplicateDecision(decisionKey(e.txId, d.newRow.txId), "keep");
        } else {
          for (const e of d.existing) project.setDuplicateDecision(decisionKey(e.txId, d.newRow.txId), `drop:${d.newRow.txId}`);
          out.duplicatesLeftOut++;
          out.rows--;
        }
      }
      rebuildLedger(project);
      const late = preview.late.map((r) => r.txId);
      const skip = late.filter((id) => this.skipLate.has(id));
      const accept = new Set(late.filter((id) => !this.skipLate.has(id)));
      if (skip.length > 0) ignoreLate(project, skip);
      if (accept.size > 0) acceptLate(project, accept);
      out.late = accept.size;
    });
    this.clear();
    return out;
  }

  clear(): void {
    this.files = [];
    this.fixes = [];
    this.keepDuplicates.clear();
    this.skipLate.clear();
    this.accountOwners = {};
  }
}

interface CommitResult {
  files: number;
  /** Rows added to the ledger (unreadable rows and duplicates left out are not counted). */
  rows: number;
  fixes: number;
  /** Rows added to locked months. */
  late: number;
  duplicatesLeftOut: number;
}
