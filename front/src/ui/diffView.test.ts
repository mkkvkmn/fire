// The change view: months that open, with the classification totals and the rows that change.
import { describe, expect, it } from "vitest";
import { diffLedger } from "../engine/diff";
import type { LedgerRow } from "../engine/types";
import { diffRowCount, renderDiff, renderReview } from "./diffView";

function row(over: Partial<LedgerRow> = {}): LedgerRow {
  return {
    rowId: "r-1",
    txId: "r-1",
    date: "2026-02-03",
    month: "2026-02",
    account: "tili",
    description: "Kauppa Malli",
    info: "",
    amountOriginal: -60,
    class: "menot",
    category: "ruoka",
    subCategory: "",
    ruleId: "1",
    sourceFile: "f.csv",
    rowType: "Actual",
    share: 1,
    amount: -60,
    owner: "Aino",
    split: false,
    ...over,
  };
}

/** The text of the rendered view, tags out and spaces as one. */
const text = (h: string) =>
  h
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|\u00a0/g, " ")
    .replace(/\s+/g, " ");

describe("renderDiff", () => {
  it("says so when nothing changes", () => {
    expect(text(renderDiff(diffLedger([row()], [row()])))).toContain("Ei muutoksia.");
  });

  it("shows a month's changed classification totals and its rows", () => {
    const before = [row(), row({ rowId: "r-2", txId: "r-2", description: "Vanha nimi" })];
    const after = [
      row({ category: "ravintolat" }),
      row({ rowId: "r-2", txId: "r-2", description: "Uusi nimi" }),
      row({ rowId: "r-3", txId: "r-3", month: "2026-03", date: "2026-03-01", amount: 120, class: "tulot", category: "palkka" }),
    ];
    const d = diffLedger(before, after);
    expect(diffRowCount(d)).toBe(3);
    const html = renderDiff(d);
    const out = text(html);
    expect(out).toContain("2 kuukautta muuttuu · 3 riviä");
    // the classification change moves 60 from one total to the other; the renamed row moves nothing
    expect(out).toContain("menot / ruoka");
    expect(out).toContain("menot / ravintolat");
    expect(out).toContain("Luokittelu: menot / ruoka → menot / ravintolat");
    expect(out).toContain("Selite: Vanha nimi → Uusi nimi");
    expect(out).toContain("Uusi rivi");
    expect(html.match(/<details class="diff-month/g)).toHaveLength(2);
  });

  it("marks a month where only texts change, so it can be hidden", () => {
    const d = diffLedger(
      [row(), row({ rowId: "r-2", txId: "r-2", month: "2026-03", date: "2026-03-01" })],
      [row({ description: "Uusi" }), row({ rowId: "r-2", txId: "r-2", month: "2026-03", date: "2026-03-01", category: "muu" })],
    );
    const html = renderDiff(d);
    expect(html.match(/diff-month quiet/g)).toHaveLength(1);
    expect(html).toContain("diff-only-amounts");
  });
});

describe("renderReview", () => {
  it("groups the rows by where their classification goes, and lists the rest apart", () => {
    const before = [row(), row({ rowId: "r-2", txId: "r-2" }), row({ rowId: "r-3", txId: "r-3", amount: -5 })];
    const after = [
      row({ category: "herkut" }),
      row({ rowId: "r-2", txId: "r-2", class: "pois", category: "siirrot" }),
      row({ rowId: "r-3", txId: "r-3", amount: -5, description: "Kauppa Malli Oy" }),
    ];
    const out = renderReview(diffLedger(before, after));
    // 60 + 60 change classification; the third row only gets a new description
    expect(out).toContain("120,00");
    expect(out.match(/class="review-group "/g)).toHaveLength(3);
    // two moves, and under "the classification stays" one group by what changes
    expect(out.match(/class="review-group sub"/g)).toHaveLength(3);
    expect(out).toContain("Muuttuu: Selite");
    expect(out).toContain("Kauppa Malli → Kauppa Malli Oy");
  });

  it("says so when nothing changes", () => {
    expect(renderReview(diffLedger([row()], [row()]))).toContain("<p");
    expect(renderReview(diffLedger([row()], [row()]))).not.toContain("review-group");
  });
});
