// Editing one transaction's fix: only changed fields are kept, the fix is replaced in place, and a
// locked month refuses the change.
import type { SqlJsStatic } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { defaultProfile } from "../engine/profiles";
import { Project } from "../storage/project";
import { loadSqlJs } from "../storage/sqljs";
import {
  bulkFix,
  compiledRules,
  deleteTransaction,
  deletedTransactions,
  restoreTransaction,
  dropInvalid,
  fixFromValues,
  fixOnWaiting,
  importFile,
  isWaiting,
  originalValues,
  rebuildLedger,
  recalcOpen,
  reviewData,
  saveDraft,
  setLock,
  setTransactionFix,
} from "./service";

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await loadSqlJs();
});

const bank = defaultProfile({
  id: "bank",
  name: "bank",
  filePattern: "bank",
  delimiter: ";",
  columns: { date: "Päivä", amount: "Summa", description: ["Saaja"], info: [] },
});

function setup(): Project {
  const p = Project.create(SQL);
  p.setSettings({ defaultOwner: "a" });
  p.setRules([
    {
      id: "1",
      account: "",
      description: "Prisma",
      info: "",
      amount: "any",
      class: "menot",
      category: "ruoka",
      subCategory: "",
    },
  ]);
  importFile(
    p,
    "bank.csv",
    new TextEncoder().encode(["Päivä;Summa;Saaja", "10.1.2024;-5,00;Prisma", "10.3.2024;-7,00;Prisma"].join("\n")),
    bank,
  );
  rebuildLedger(p);
  return p;
}

describe("transaction fix", () => {
  it("keeps only the fields that change", () => {
    const p = setup();
    const row = p.getSourceRows()[0]!;
    const orig = originalValues(row, compiledRules(p));
    expect([orig.class, orig.category, orig.amount]).toEqual(["menot", "ruoka", -5]);
    expect(fixFromValues("1", row.txId, orig, { ...orig })).toBeNull();
    expect(
      fixFromValues("1", row.txId, orig, {
        ...orig,
        category: "Ruoka",
        amount: -5.001,
      }),
    ).toBeNull();
    expect(
      fixFromValues("1", row.txId, orig, {
        ...orig,
        category: "lahjat",
        description: "",
      }),
    ).toEqual({ id: "1", txId: row.txId, category: "lahjat" });
  });

  it("replaces the transaction's fix in place and removes it", () => {
    const p = setup();
    const [a, b] = p.getSourceRows();
    p.setFixes([
      { id: "1", txId: a!.txId, category: "x" },
      { id: "2", txId: b!.txId, category: "y" },
    ]);
    expect(
      setTransactionFix(p, a!.txId, {
        id: "1",
        txId: a!.txId,
        category: "lahjat",
      }),
    ).toEqual([]);
    expect(p.getFixes().map((f) => [f.id, f.category])).toEqual([
      ["1", "lahjat"],
      ["2", "y"],
    ]);
    expect(p.getLedger().find((r) => r.txId === a!.txId)?.category).toBe("lahjat");
    setTransactionFix(p, a!.txId, null);
    expect(p.getFixes().map((f) => f.id)).toEqual(["2"]);
    expect(p.getLedger().find((r) => r.txId === a!.txId)?.category).toBe("ruoka");
  });

  it("refuses a change in a locked month", () => {
    const p = setup();
    setLock(p, "2024-02");
    const jan = p.getSourceRows().find((r) => r.fields.date?.startsWith("2024-01"))!;
    expect(
      setTransactionFix(p, jan.txId, {
        id: "1",
        txId: jan.txId,
        category: "lahjat",
      }),
    ).toEqual(["1"]);
    expect(p.getFixes()).toEqual([]);
  });
});

describe("unreadable rows", () => {
  it("leaves a row with a broken date out for good", () => {
    const p = setup();
    importFile(p, "bank2.csv", new TextEncoder().encode(["Päivä;Summa;Saaja", "31.20.2026;-9,00;Asuntolaina"].join("\n")), bank);
    rebuildLedger(p);
    const bad = reviewData(p).invalid;
    expect(bad.map((r) => r.columns["Päivä"])).toEqual(["31.20.2026"]);
    dropInvalid(p, [bad[0]!.txId]);
    expect(reviewData(p).invalid).toEqual([]);
    expect(p.getLedger()).toHaveLength(2);
  });
});

describe("deleting a transaction", () => {
  it("leaves the ledger, can be restored, and is refused in a locked month", () => {
    const p = setup();
    const [jan, mar] = p.getSourceRows();
    expect(deleteTransaction(p, mar!.txId)).toBe(true);
    expect(p.getLedger().map((r) => r.txId)).toEqual([jan!.txId]);
    expect(deletedTransactions(p).map((r) => r.txId)).toEqual([mar!.txId]);
    restoreTransaction(p, mar!.txId);
    expect(p.getLedger()).toHaveLength(2);
    expect(deletedTransactions(p)).toEqual([]);
    setLock(p, "2024-02");
    expect(deleteTransaction(p, jan!.txId)).toBe(false);
    expect(p.getLedger()).toHaveLength(2);
  });
});

describe("bulk fix", () => {
  it("sets one description on many transactions, and keeps what an old fix set", () => {
    const p = setup();
    const [a, b] = p.getSourceRows();
    p.setFixes([{ id: "1", txId: a!.txId, category: "lahjat" }]);
    expect(bulkFix(p, [a!.txId, b!.txId], { description: "Kauppa Malli" })).toEqual({
      changed: 2,
      locked: 0,
      other: 0,
      keptSubCategories: [],
    });
    expect(p.getFixes()).toEqual([
      { id: "1", txId: a!.txId, description: "Kauppa Malli", category: "lahjat" },
      { id: "2", txId: b!.txId, description: "Kauppa Malli" },
    ]);
    expect(p.getLedger().map((r) => r.description)).toEqual(["Kauppa Malli", "Kauppa Malli"]);
    // the same edit again changes nothing
    expect(bulkFix(p, [a!.txId, b!.txId], { description: "Kauppa Malli" })).toEqual({
      changed: 0,
      locked: 0,
      other: 0,
      keptSubCategories: [],
    });
  });

  it("sets the classification, and skips a transaction in a locked month", () => {
    const p = setup();
    const [a, b] = p.getSourceRows();
    setLock(p, "2024-02");
    expect(bulkFix(p, [a!.txId, b!.txId], { class: "menot", category: "herkut" })).toEqual({
      changed: 1,
      locked: 1,
      other: 0,
      keptSubCategories: [],
    });
    expect(p.getFixes()).toEqual([{ id: "1", txId: b!.txId, category: "herkut" }]);
    const byDate = [...p.getLedger()].sort((x, y) => x.date.localeCompare(y.date));
    expect(byDate.map((r) => r.category)).toEqual(["ruoka", "herkut"]);
  });

  it("leaves a transaction with a split fix or with no source row as it is, and counts them", () => {
    const p = setup();
    const [a, b] = p.getSourceRows();
    const parts = [
      { amount: -2, class: "menot", category: "ruoka", subCategory: "" },
      { amount: -3, class: "menot", category: "koti", subCategory: "" },
    ];
    saveDraft(p, { fixes: [{ id: "1", txId: a!.txId, parts }] });
    const out = bulkFix(p, [a!.txId, b!.txId, "gone-1"], { description: "Kauppa Malli" });
    expect(out).toEqual({ changed: 1, locked: 0, other: 2, keptSubCategories: [] });
    expect(p.getFixes()[0]).toEqual({ id: "1", txId: a!.txId, parts });
    expect(
      p
        .getLedger()
        .filter((r) => r.txId === a!.txId)
        .map((r) => r.description),
    ).toEqual(["Prisma", "Prisma"]);
  });

  it("gives the rows their own values back when the corrections are removed", () => {
    const p = setup();
    const before = p.getLedger();
    const ids = p.getSourceRows().map((r) => r.txId);
    bulkFix(p, ids, { description: "Kauppa Malli", class: "menot", category: "herkut", subCategory: "karkki" });
    expect(p.getLedger().map((r) => [r.description, r.category, r.subCategory])).toEqual([
      ["Kauppa Malli", "herkut", "karkki"],
      ["Kauppa Malli", "herkut", "karkki"],
    ]);
    for (const id of ids) setTransactionFix(p, id, null);
    expect(p.getLedger()).toEqual(before);
  });

  it("names the subcategory that stays when the new class and category come without one, as in the editor of one row", () => {
    const p = setup();
    saveDraft(p, { rules: [{ ...p.getRules()[0]!, subCategory: "kauppa" }] });
    const [a, b] = p.getSourceRows();
    expect(bulkFix(p, [a!.txId], { class: "menot", category: "herkut" }).keptSubCategories).toEqual(["kauppa"]);
    // the editor of one row, with the subcategory emptied
    const orig = originalValues(b!, compiledRules(p));
    setTransactionFix(p, b!.txId, fixFromValues("2", b!.txId, orig, { ...orig, category: "herkut", subCategory: "" }));
    expect(p.getLedger().map((r) => [r.category, r.subCategory])).toEqual([
      ["herkut", "kauppa"],
      ["herkut", "kauppa"],
    ]);
    // a subcategory that is given replaces it: nothing to name
    expect(bulkFix(p, [a!.txId], { class: "menot", category: "herkut", subCategory: "karkki" }).keptSubCategories).toEqual([]);
  });
});

describe("a correction on a row that waits after the lock opened", () => {
  /** January is stored as ruoka/kauppa; the rule gives it koti/sis since, and that change waits. */
  function waiting(): { p: Project; id: string } {
    const p = setup();
    saveDraft(p, { rules: [{ ...p.getRules()[0]!, subCategory: "kauppa" }] });
    setLock(p, "2024-01");
    saveDraft(p, { rules: [{ ...p.getRules()[0]!, category: "koti", subCategory: "sis" }] });
    setLock(p, "");
    return { p, id: p.getSourceRows().find((r) => r.fields.date === "2024-01-10")!.txId };
  }
  const values = (p: Project, id: string) => {
    const r = p.getLedger().find((x) => x.txId === id)!;
    return [r.description, r.category, r.subCategory];
  };

  it("a bulk edit of the description keeps its class waiting, and so does removing the correction", () => {
    const { p, id } = waiting();
    expect(bulkFix(p, [id], { description: "Kauppa Malli" }).changed).toBe(1);
    expect(p.getFixes()).toEqual([{ id: "1", txId: id, description: "Kauppa Malli" }]);
    expect(values(p, id)).toEqual(["Kauppa Malli", "ruoka", "kauppa"]);
    expect(isWaiting(p, id)).toBe(true);
    setTransactionFix(p, id, null);
    expect(values(p, id)).toEqual(["Prisma", "ruoka", "kauppa"]);
    recalcOpen(p);
    expect(values(p, id)).toEqual(["Prisma", "koti", "sis"]);
  });

  it("a bulk edit to the class that the rules give now is saved, and nothing waits any more", () => {
    const { p, id } = waiting();
    expect(bulkFix(p, [id], { class: "menot", category: "koti", subCategory: "sis" }).changed).toBe(1);
    expect(values(p, id)).toEqual(["Prisma", "koti", "sis"]);
    expect(p.getSettings().held).toEqual({});
  });

  it("a new category keeps the class it was given with, also when the rules give another class since", () => {
    for (const bulk of [true, false]) {
      const { p, id } = waiting();
      saveDraft(p, { rules: [{ ...p.getRules()[0]!, class: "menot", category: "ruoka", subCategory: "kauppa" }] });
      setLock(p, "2024-01");
      saveDraft(p, { rules: [{ ...p.getRules()[0]!, class: "pois", category: "koti", subCategory: "" }] });
      setLock(p, "");
      const row = p.getLedger().find((r) => r.txId === id)!;
      if (bulk) bulkFix(p, [id], { class: "menot", category: "herkut" });
      else setTransactionFix(p, id, fixOnWaiting("1", row, undefined, { ...row, category: "herkut" }));
      recalcOpen(p);
      const after = p.getLedger().find((r) => r.txId === id)!;
      expect([after.class, after.category]).toEqual(["menot", "herkut"]);
    }
  });

  it("a bulk edit to the class the row has already keeps it through the review", () => {
    const { p, id } = waiting();
    expect(bulkFix(p, [id], { class: "menot", category: "ruoka", subCategory: "kauppa" }).changed).toBe(1);
    recalcOpen(p);
    expect(values(p, id)).toEqual(["Prisma", "ruoka", "kauppa"]);
  });

  it("a bulk edit of the class names the subcategory the row keeps", () => {
    const { p, id } = waiting();
    expect(bulkFix(p, [id], { class: "menot", category: "herkut" }).keptSubCategories).toEqual(["kauppa"]);
    expect(values(p, id)).toEqual(["Prisma", "herkut", "kauppa"]);
  });

  it("the editor of one row saves only what the user changed on the stored row", () => {
    const { p, id } = waiting();
    const row = p.getLedger().find((r) => r.txId === id)!;
    const fix = fixOnWaiting("1", row, undefined, { ...row, description: "Kauppa Malli" });
    expect(fix).toEqual({ id: "1", txId: id, description: "Kauppa Malli" });
    setTransactionFix(p, id, fix);
    expect(values(p, id)).toEqual(["Kauppa Malli", "ruoka", "kauppa"]);
    // an emptied field takes that value out of the correction
    const again = p.getLedger().find((r) => r.txId === id)!;
    expect(fixOnWaiting("1", again, fix!, { ...again, description: "" })).toBeNull();
    expect(fixOnWaiting("1", again, fix!, { ...again })).toEqual(fix);
  });
});
