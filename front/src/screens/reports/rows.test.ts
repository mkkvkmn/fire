// Tests for the filters and the sort of Tapahtumat.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportState } from "../../app/reportState";
import type { Session } from "../../app/session";
import type { Fix, LedgerRow } from "../../engine/types";
import { filterRows, RowsScreen } from "./rows";

afterEach(() => vi.unstubAllGlobals());

function row(rowId: string, date: string, over: Partial<LedgerRow> = {}): LedgerRow {
  return {
    rowId,
    txId: rowId,
    date,
    month: date.slice(0, 7),
    account: "bank",
    description: "Shop",
    info: "",
    amountOriginal: -5,
    class: "menot",
    category: "food",
    subCategory: "",
    ruleId: "1",
    sourceFile: "bank.csv",
    rowType: "Actual",
    share: 1,
    amount: -5,
    owner: "Ada",
    split: false,
    ...over,
  };
}

const ids = (pool: LedgerRow[], o: Partial<Parameters<typeof filterRows>[1]> = {}) =>
  filterRows(pool, {
    period: { from: "2024-01", to: "2024-12" },
    filter: {},
    query: "",
    sources: new Map(),
    fixesByTx: null,
    sort: { key: "date", desc: true },
    ...o,
  }).map((r) => r.rowId);

describe("the rows Tapahtumat shows", () => {
  it("are of the first to the last month of the period", () => {
    const pool = [row("a", "2023-12-31"), row("b", "2024-01-01"), row("c", "2024-12-31"), row("d", "2025-01-01")];
    expect(ids(pool)).toEqual(["c", "b"]);
  });

  it("fit the category filter", () => {
    const pool = [row("a", "2024-01-01"), row("b", "2024-01-02", { category: "travel" })];
    expect(ids(pool, { filter: { class: "menot", category: "travel" } })).toEqual(["b"]);
  });

  it("are found by their own text or by a column of the source file, in any letter case", () => {
    const pool = [row("a", "2024-01-01", { description: "Corner Shop" }), row("b", "2024-01-02"), row("c", "2024-01-03")];
    const sources = new Map([["b", "reference 1234 corner street"]]);
    expect(ids(pool, { query: " CORNER ", sources })).toEqual(["b", "a"]);
    expect(ids(pool, { query: "1234", sources })).toEqual(["b"]);
  });

  it("are only the corrected ones when asked", () => {
    const pool = [row("a", "2024-01-01", { ruleId: "7" }), row("b", "2024-01-02", { ruleId: "7" })];
    const fix: Fix = { id: "7", txId: "a", category: "travel" };
    expect(ids(pool, { fixesByTx: new Map([["a", [fix]]]) })).toEqual(["a"]);
  });

  it("sort by each column both ways, and rows that tie stay newest first", () => {
    const pool = [
      row("a", "2024-01-01", { description: "x", account: "x", class: "x", owner: "x", amount: 1 }),
      row("b", "2024-01-02", { description: "Y", account: "Y", class: "Y", owner: "Y", amount: 2 }),
      row("d", "2024-01-03", { description: "x", account: "x", class: "x", owner: "x", amount: 1 }),
      row("c", "2024-01-03", { description: "x", account: "x", class: "x", owner: "x", amount: 1 }),
    ];
    for (const key of ["description", "account", "class", "owner", "amount"] as const) {
      expect([key, ids(pool, { sort: { key, desc: false } })]).toEqual([key, ["c", "d", "a", "b"]]);
      expect([key, ids(pool, { sort: { key, desc: true } })]).toEqual([key, ["b", "c", "d", "a"]]);
    }
    expect(ids(pool, { sort: { key: "date", desc: false } })).toEqual(["a", "b", "c", "d"]);
    expect(ids(pool)).toEqual(["c", "d", "b", "a"]);
  });
});

describe("the filters of Tapahtumat", () => {
  it("do not stay for the next project", () => {
    vi.stubGlobal("document", { addEventListener: () => undefined });
    const root = { addEventListener: () => undefined };
    const state = { drill: null };
    const screen = new RowsScreen(root as unknown as HTMLElement, state as unknown as ReportState, {} as Session);
    const inside = screen as unknown as { local: object; query: string; onlyFixed: boolean; selected: Set<string>; filtered(): boolean };
    inside.local = { category: "food" };
    inside.query = "zzzz";
    inside.onlyFixed = true;
    inside.selected.add("a");
    expect(inside.filtered()).toBe(true);
    screen.projectChanged();
    expect(inside.filtered()).toBe(false);
    expect(inside.selected.size).toBe(0);
  });
});
