// Locked periods: months up to the locked-through month keep their stored ledger rows. Only open
// months take freshly computed rows. Source rows dated in a locked month that the stored ledger
// does not have yet are "late rows": they wait in Review until accepted.
import { txOfRowId } from "./ids";
import type { LedgerRow } from "./types";

/** True when `month` (`YYYY-MM`) is at or before `lockedThrough`. Nothing is locked when it is "". */
export function isLocked(month: string, lockedThrough: string): boolean {
  return lockedThrough !== "" && month <= lockedThrough;
}

/** `YYYY-MM` of the month before the given date. */
export function previousMonth(today: Date): string {
  const y = today.getFullYear();
  const m = today.getMonth(); // 0-based, so this is already the previous month's 1-based number
  return m === 0 ? `${y - 1}-12` : `${y}-${String(m).padStart(2, "0")}`;
}

export interface LockMerge {
  /** Stored rows of locked months plus computed rows of open months. */
  ledger: LedgerRow[];
  /** Computed rows in locked months whose transaction the stored ledger does not have. */
  late: LedgerRow[];
}

/**
 * Combines the stored ledger with a fresh computation under a lock. Locked months keep exactly
 * their stored rows (target rows included). Computed actual rows in locked months are late when
 * their transaction is not in the stored ledger and not ignored; `accept` lists late
 * transactions to add now. A row whose date moved over the lock (its file profile reads another date
 * column) stays where it is stored until both months are open: no row is lost or there twice.
 */
export function mergeLocked(
  stored: LedgerRow[],
  computed: LedgerRow[],
  lockedThrough: string,
  opts: { accept?: ReadonlySet<string>; ignore?: ReadonlySet<string> } = {},
): LockMerge {
  if (lockedThrough === "") return { ledger: computed, late: [] };
  const locked = (r: LedgerRow) => isLocked(r.month, lockedThrough);
  const storedTx = new Set<string>();
  const storedLockedTx = new Set<string>();
  const storedOpen = new Set<string>();
  const ledger: LedgerRow[] = [];
  for (const r of stored) {
    if (r.txId !== "") storedTx.add(r.txId);
    if (locked(r)) {
      ledger.push(r);
      if (r.txId !== "") storedLockedTx.add(r.txId);
    } else storedOpen.add(r.rowId);
  }
  const late: LedgerRow[] = [];
  /** Rows and transactions with a computed row in a locked month, and transactions with one in an open month. */
  const toLocked = new Set<string>();
  const toLockedTx = new Set<string>();
  const toOpenTx = new Set<string>();
  for (const r of computed) {
    if (!locked(r)) {
      if (r.txId !== "") toOpenTx.add(r.txId);
      // moved out of a locked month, which keeps its row
      if (!storedLockedTx.has(r.txId) || storedOpen.has(r.rowId)) ledger.push(r);
      continue;
    }
    if (r.rowType !== "Actual") continue;
    toLocked.add(r.rowId);
    toLockedTx.add(r.txId);
    if (storedTx.has(r.txId) || opts.ignore?.has(r.txId)) continue;
    if (opts.accept?.has(r.txId)) ledger.push(r);
    else late.push(r);
  }
  // moved into a locked month, which takes no row
  for (const r of stored) {
    if (locked(r) || r.txId === "") continue;
    if (toLocked.has(r.rowId) || (toLockedTx.has(r.txId) && !toOpenTx.has(r.txId))) ledger.push(r);
  }
  return { ledger, late };
}

/** The mark of a held row that the current settings no longer give at all. */
export const HELD_GONE = "-";

/**
 * A short mark of what a report shows of a row. A held row waits as long as the settings give it
 * this same result: a save that changes the result shows the row in its own preview, and frees it.
 */
export function rowMark(r: LedgerRow): string {
  const text = [r.month, r.date, r.class, r.category, r.subCategory, r.owner, r.account, r.description, r.info, r.amount.toFixed(4)].join(
    "\u0001",
  );
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) + 0x7ed55d16;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** What is held and released together: every row of a transaction, or one target row. */
export function heldGroup(r: LedgerRow): string {
  return r.rowType === "Target" ? r.rowId : r.txId;
}

/** The group of a held row id, also when no row has that id any more. */
function groupOfId(rowId: string): string {
  return rowId.startsWith("target:") ? rowId : txOfRowId(rowId);
}

/** The groups that have a held row. */
export function heldGroups(held: Readonly<Record<string, string>>): Set<string> {
  return new Set(Object.keys(held).map(groupOfId));
}

/** The held marks without the rows of these transactions. */
export function releaseHeld(held: Readonly<Record<string, string>>, txIds: ReadonlySet<string>): Record<string, string> {
  return Object.fromEntries(Object.entries(held).filter(([id]) => !txIds.has(groupOfId(id))));
}

/**
 * The rows of `groups` that differ between the stored and the computed ledger, as held marks:
 * nothing of them changes until the user has seen the change.
 */
export function holdDifferences(stored: LedgerRow[], computed: LedgerRow[], groups: ReadonlySet<string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (groups.size === 0) return out;
  const now = new Set(computed.map((r) => r.rowId));
  const old = new Map(stored.map((r) => [r.rowId, r]));
  for (const r of computed) {
    if (!groups.has(heldGroup(r))) continue;
    const s = old.get(r.rowId);
    if (!s || rowMark(s) !== rowMark(r)) out[r.rowId] = rowMark(r);
  }
  for (const r of stored) if (groups.has(heldGroup(r)) && !now.has(r.rowId)) out[r.rowId] = HELD_GONE;
  return out;
}

/**
 * Puts the stored rows back for the held transactions. `ledger` is the merge of the lock; `computed`
 * is the whole fresh computation. A transaction waits as a whole: when the settings give any of its
 * rows another result than when it was held, all its rows are free, so an old row never stays beside
 * the rows that replace it. Returns the ledger and the marks that still hold.
 */
export function applyHeld(
  stored: LedgerRow[],
  ledger: LedgerRow[],
  computed: LedgerRow[],
  held: Readonly<Record<string, string>>,
  lockedThrough: string,
): { ledger: LedgerRow[]; held: Record<string, string> } {
  const groups = heldGroups(held);
  if (groups.size === 0) return { ledger, held: {} };
  const inGroups = (rows: LedgerRow[]) => rows.filter((r) => groups.has(heldGroup(r)));
  const oldRows = inGroups(stored);
  const nowRows = inGroups(computed);
  const old = new Map(oldRows.map((r) => [r.rowId, r]));
  const now = new Map(nowRows.map((r) => [r.rowId, r]));

  // a transaction with no row in an open month has nothing to wait for
  const waits = new Set([...oldRows, ...nowRows].filter((r) => !isLocked(r.month, lockedThrough)).map(heldGroup));
  for (const [id, mark] of Object.entries(held)) {
    const r = now.get(id);
    if ((r ? rowMark(r) : HELD_GONE) !== mark) waits.delete(groupOfId(id));
  }
  // a row with no mark was the same in both: a difference now comes from a save
  for (const r of nowRows) {
    const s = old.get(r.rowId);
    if (!Object.hasOwn(held, r.rowId) && (!s || rowMark(s) !== rowMark(r))) waits.delete(heldGroup(r));
  }
  for (const r of oldRows) if (!Object.hasOwn(held, r.rowId) && !now.has(r.rowId)) waits.delete(heldGroup(r));
  if (waits.size === 0) return { ledger, held: {} };

  const keep = new Map<string, LedgerRow[]>();
  for (const r of oldRows) {
    const g = heldGroup(r);
    if (!waits.has(g)) continue;
    const rows = keep.get(g);
    if (rows) rows.push(r);
    else keep.set(g, [r]);
  }
  const out: LedgerRow[] = [];
  const done = new Set<string>();
  for (const r of ledger) {
    const g = heldGroup(r);
    if (!waits.has(g)) out.push(r);
    else if (!done.has(g)) {
      // at the place of its first row; a transaction that is not stored yet stays out
      done.add(g);
      out.push(...(keep.get(g) ?? []));
    }
  }
  for (const [g, rows] of keep) if (!done.has(g)) out.push(...rows);
  return { ledger: out, held: Object.fromEntries(Object.entries(held).filter(([id]) => waits.has(groupOfId(id)))) };
}
