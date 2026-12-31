// Transaction ids. content hash = hash of the account plus every source column of the row;
// tx_id = content hash + occurrence number among identical rows. Independent of file name,
// mapping, rules and owner. A stored row keeps its id: when its account gets a new name, only its
// content hash changes, so that a later export with the new name still finds it.
import { sha256Hex } from "./sha256";

/** Hex characters of the SHA-256 kept in ids (80 bits). */
const HASH_LENGTH = 20;

export function contentHash(account: string, columns: Record<string, string>): string {
  const entries = Object.keys(columns)
    .sort()
    .map((k) => [k, columns[k] ?? ""]);
  return sha256Hex(JSON.stringify([account, entries])).slice(0, HASH_LENGTH);
}

export function txId(hash: string, occurrence: number): string {
  return `${hash}-${occurrence}`;
}

interface IdAssignment {
  hash: string;
  occurrence: number;
  txId: string;
  /** True when the project already holds this row (an overlapping export); txId is then its stored id. */
  alreadyImported: boolean;
}

/**
 * Adds the ids of stored rows to `ids`, by content hash: the `existing` input of assignIds. A list is as
 * long as the highest occurrence, also when a project lacks a lower one: an export then adds no row again.
 */
export function storedIds(rows: readonly { contentHash: string; occurrence: number; txId: string }[], ids = new Map<string, string[]>()) {
  for (const r of rows) {
    const list = ids.get(r.contentHash);
    if (list) list.push(r.txId);
    else ids.set(r.contentHash, [r.txId]);
  }
  for (const r of rows) {
    const list = ids.get(r.contentHash)!;
    list.length = Math.max(list.length, r.occurrence);
  }
  return ids;
}

/** What an Excel error cell was read as before its text was: a stored row can have the number. */
const ERROR_CODES: Record<string, string> = {
  "#NULL!": "0",
  "#DIV/0!": "7",
  "#VALUE!": "15",
  "#REF!": "23",
  "#NAME?": "29",
  "#NUM!": "36",
  "#N/A": "42",
  "#GETTING_DATA": "43",
};

/** The hash that the project has the row under: a row with an Excel error can be stored with the error's number. */
function storedHash(account: string, columns: Record<string, string>, existing: ReadonlyMap<string, readonly string[]>): string {
  const hash = contentHash(account, columns);
  if (existing.has(hash) || !Object.values(columns).some((v) => Object.hasOwn(ERROR_CODES, v))) return hash;
  const old = contentHash(account, Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, ERROR_CODES[v] ?? v])));
  return existing.has(old) ? old : hash;
}

/**
 * Assigns ids to the rows of one import. `existing` holds the rows the project already has (storedIds).
 * Within the import, identical rows get occurrences 1, 2, 3...; those that the project has get their stored ids.
 */
export function assignIds(
  rows: { account: string; columns: Record<string, string> }[],
  existing: ReadonlyMap<string, readonly string[]>,
): IdAssignment[] {
  const seen = new Map<string, number>();
  const taken = new Set([...existing.values()].flat());
  return rows.map((r) => {
    const hash = storedHash(r.account, r.columns, existing);
    const occurrence = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, occurrence);
    const stored = existing.get(hash) ?? [];
    if (occurrence <= stored.length) return { hash, occurrence, txId: stored[occurrence - 1] ?? stored[0]!, alreadyImported: true };
    let id = txId(hash, occurrence);
    // a row stored before its account got a new name can have the id already
    while (taken.has(id)) id += "-1";
    return { hash, occurrence, txId: id, alreadyImported: false };
  });
}

/** Ledger row id: the tx id, plus the owner for split rows. */
export function ledgerRowId(tx: string, owner: string, split: boolean): string {
  return split ? `${tx}:${owner}` : tx;
}

/** The tx id in an actual row's id, also of a member's row (`:owner`) and of a part of a split fix (`#n`). */
export function txOfRowId(rowId: string): string {
  return rowId.split(/[:#]/, 1)[0]!;
}
