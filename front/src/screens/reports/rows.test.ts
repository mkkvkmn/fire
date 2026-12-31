// Tests for the filters and the sort of Tapahtumat.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportState } from "../../app/reportState";
import type { Session } from "../../app/session";
import type { Fix, LedgerRow } from "../../engine/types";
import { classTotalsLine, filterRows, RowsScreen } from "./rows";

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

describe("the totals over the Tapahtumat table", () => {
  const text = (rows: LedgerRow[]) =>
    classTotalsLine(rows, "2024-02")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  it("are one per class in the order of the class filter, rows with no class last", () => {
    const rows = [
      row("a", "2024-01-01", { class: "", amount: -3 }),
      row("b", "2024-01-02", { class: "tulot", amount: 100 }),
      row("c", "2024-01-03", { amount: -5 }),
      row("d", "2024-01-04", { amount: -7 }),
    ];
    expect(text(rows)).toBe("4 riviä Menot −12,00 € Tulot 100,00 € luokittelematon −3,00 €");
  });

  it("show a balance class as the balance of the month given, with the month", () => {
    const rows = [row("a", "2024-01-31", { class: "varat", amount: 250 }), row("b", "2024-02-29", { class: "varat", amount: 300 })];
    expect(text(rows)).toBe("2 riviä Varat 300,00 € 02/2024");
  });

  it("have no balance for an account whose balances end before the month", () => {
    const rows = [
      row("a", "2024-01-31", { account: "old", class: "varat", amount: 250 }),
      row("b", "2024-02-29", { account: "new", class: "varat", amount: 300 }),
    ];
    expect(text(rows.filter((r) => r.account === "old"))).toBe("1 rivi");
  });

  it("count one row as one", () => {
    expect(text([row("a", "2024-01-01", { amount: -5 })])).toBe("1 rivi Menot −5,00 €");
  });

  it("are the row count alone with no rows", () => {
    expect(text([])).toBe("0 riviä");
  });
});

describe("a letter written as two characters", () => {
  it("is found by a search that writes it as one, and the other way round", () => {
    const pool = [
      row("a", "2024-01-01", { description: "Ka\u0308ytto\u0308 Oy" }),
      row("b", "2024-01-02", { description: "K\u00e4ytt\u00f6 Oy" }),
    ];
    expect(ids(pool, { query: "k\u00e4ytt\u00f6" })).toEqual(["b", "a"]);
    expect(ids(pool, { query: "ka\u0308ytto\u0308" })).toEqual(["b", "a"]);
  });
});
