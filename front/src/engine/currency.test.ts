// The rows a file marks as another currency than the euro: fire reads every amount as euros.
import { describe, expect, it } from "vitest";
import { foreignCurrencies } from "./currency";
import { defaultProfile } from "./profiles";
import { isTableFileName } from "./tables";
import type { SourceRow } from "./types";

const profile = defaultProfile({ id: "bank", name: "bank" });
const row = (columns: Record<string, string>) => ({ columns }) as SourceRow;

describe("rows in another currency", () => {
  it("are counted per currency from a column named Valuutta or Currency, most rows first", () => {
    const rows = [
      row({ Valuutta: "EUR" }),
      row({ Valuutta: "usd" }),
      row({ Valuutta: " USD " }),
      row({ Valuutta: "SEK" }),
      row({ Valuutta: "" }),
    ];
    expect(foreignCurrencies(rows, profile)).toEqual([
      { currency: "USD", rows: 2 },
      { currency: "SEK", rows: 1 },
    ]);
    expect(foreignCurrencies([row({ currency: "GBP" })], profile)).toEqual([{ currency: "GBP", rows: 1 }]);
  });

  it("are none when every row is in euros, or the file has no currency column", () => {
    expect(foreignCurrencies([row({ Valuutta: "EUR" }), row({ Valuutta: "€" })], profile)).toEqual([]);
    expect(foreignCurrencies([row({ "Currency Amount": "USD" })], profile)).toEqual([]);
    expect(foreignCurrencies([], profile)).toEqual([]);
  });

  it("are not counted for a file read by a preprocessor: the Nordnet report names the currency of the price", () => {
    expect(foreignCurrencies([row({ currency: "USD" })], { ...profile, preprocessor: "nordnet-portfolio" })).toEqual([]);
  });
});

describe("a file name that is not a table", () => {
  it("is one with another ending than the ones fire reads", () => {
    expect(["a.csv", "a.CSV", "a.txt", "a.tsv", "a.xlsx", "a.xls", "a.xlsm"].every(isTableFileName)).toBe(true);
    expect(["photo.png", "tiliote.pdf", "a.csv.zip"].some(isTableFileName)).toBe(false);
  });

  it("is not one with no ending: it is tried as CSV", () => {
    expect(isTableFileName("export")).toBe(true);
  });

  it("is not one that ends in a date: digits after a dot are no ending", () => {
    expect(isTableFileName("tiliote 1.1.2026-31.12.2026")).toBe(true);
  });
});
