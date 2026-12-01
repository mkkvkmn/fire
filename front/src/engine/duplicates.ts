// Possible duplicates (successor of s_10_validate.py): rows from different files with a different
// content hash but the same account, date, amount and description, as happens when a bank changes
// its export format. Two such rows inside one file are two events (one export does not repeat a
// transaction), so they are never asked about. Decisions are remembered by the pair of tx ids, so a
// decided pair is not asked again.
import type { SourceRow } from "./types";

export interface DuplicateCandidate {
  key: string;
  /** The new row and the existing rows it may duplicate. */
  newRow: SourceRow;
  existing: SourceRow[];
}

export function duplicateKey(r: SourceRow): string | null {
  const f = r.fields;
  if (f.date === null || f.amount === null || f.amount === 0) return null;
  return JSON.stringify([f.account, f.date, Math.round(f.amount * 100), f.description.toLowerCase()]);
}

export function decisionKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Two rows with the same duplicate key that may be one event: another content, from another file. */
export function isCandidatePair(a: SourceRow, b: SourceRow): boolean {
  return a.contentHash !== b.contentHash && a.sourceFile !== b.sourceFile;
}

/**
 * Possible duplicates across all rows of a project: groups of rows sharing a duplicate key, with at
 * least one candidate pair not decided yet. A group with no undecided pair disappears.
 */
export function findDuplicateGroups(rows: SourceRow[], decided: ReadonlySet<string> = new Set()): SourceRow[][] {
  const groups = new Map<string, SourceRow[]>();
  for (const r of rows) {
    const k = duplicateKey(r);
    if (!k) continue;
    const list = groups.get(k) ?? [];
    list.push(r);
    groups.set(k, list);
  }
  const out: SourceRow[][] = [];
  for (const list of groups.values()) {
    const open = list.some((a, i) => list.some((b, j) => j > i && isCandidatePair(a, b) && !decided.has(decisionKey(a.txId, b.txId))));
    if (open) out.push(list);
  }
  return out;
}

export function findPossibleDuplicates(
  newRows: SourceRow[],
  existingRows: SourceRow[],
  decided: ReadonlySet<string> = new Set(),
): DuplicateCandidate[] {
  const index = new Map<string, SourceRow[]>();
  for (const r of existingRows) {
    const k = duplicateKey(r);
    if (!k) continue;
    const list = index.get(k) ?? [];
    list.push(r);
    index.set(k, list);
  }
  const out: DuplicateCandidate[] = [];
  for (const r of newRows) {
    const k = duplicateKey(r);
    if (!k) continue;
    const matches = (index.get(k) ?? []).filter((e) => isCandidatePair(e, r) && !decided.has(decisionKey(e.txId, r.txId)));
    if (matches.length > 0) out.push({ key: k, newRow: r, existing: matches });
  }
  return out;
}
