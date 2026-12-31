// Locking tests: locked months never change automatically, late rows wait in Review, and rows that
// differ after the lock opened wait for a review, whatever is saved meanwhile.
import type { SqlJsStatic } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { isEmptyDiff } from "../engine/diff";
import { isLocked, mergeLocked, previousMonth } from "../engine/lock";
import { defaultProfile } from "../engine/profiles";
import type { Rule, SourceProfile } from "../engine/types";
import { Project } from "../storage/project";
import { loadSqlJs } from "../storage/sqljs";
import { migrationList, renameCategory } from "./categories";
import {
  acceptLate,
  bulkFix,
  canFixAmount,
  deleteTransaction,
  ignoreLate,
  importFile,
  makeDefaultMember,
  previewDraft,
  previewRecalc,
  recalcOpen,
  rebuildLedger,
  renameMember,
  reviewData,
  saveDraft,
  setLock,
  setTransactionFix,
  updateProfile,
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
const enc = (lines: string[]) => new TextEncoder().encode(lines.join("\n"));
const rule = (id: string, description: string, category: string): Rule => ({
  id,
  account: "",
  description,
  info: "",
  amount: "any",
  class: "menot",
  category,
  subCategory: "",
});

function setup(): Project {
  const p = Project.create(SQL);
  p.setSettings({ defaultOwner: "a" });
  p.setRules([rule("1", "Prisma", "ruoka")]);
  importFile(p, "bank.csv", enc(["Päivä;Summa;Saaja", "10.1.2024;-5,00;Prisma", "10.3.2024;-7,00;Prisma"]), bank);
  rebuildLedger(p);
  return p;
}

const category = (p: Project, month: string) => p.getLedger().find((r) => r.month === month)?.category;

describe("lock helpers", () => {
  it("compares months and finds last month", () => {
    expect(isLocked("2024-01", "2024-02")).toBe(true);
    expect(isLocked("2024-02", "2024-02")).toBe(true);
    expect(isLocked("2024-03", "2024-02")).toBe(false);
    expect(isLocked("2024-01", "")).toBe(false);
    expect(previousMonth(new Date(2025, 0, 15))).toBe("2024-12");
    expect(previousMonth(new Date(2025, 10, 13))).toBe("2025-10");
  });
  it("returns the computed ledger when nothing is locked", () => {
    expect(mergeLocked([], [], "")).toEqual({ ledger: [], late: [] });
  });
});

describe("locked periods", () => {
  it("a rule change touching both sides of the lock changes only open rows", () => {
    const p = setup();
    setLock(p, "2024-02");
    const draft = { rules: [rule("1", "Prisma", "ruoka"), rule("2", "Prisma", "kauppa")] };
    const diff = previewDraft(p, draft);
    expect(diff.changed.map((c) => c.after.month)).toEqual(["2024-03"]);
    saveDraft(p, draft);
    expect(category(p, "2024-01")).toBe("ruoka");
    expect(category(p, "2024-03")).toBe("kauppa");
  });

  it("a new account name in the file profile offers no row of a locked month again", () => {
    const p = setup();
    setLock(p, "2024-02");
    const locked = p.getLedger().filter((r) => r.month === "2024-01");
    updateProfile(p, { ...bank, account: "bank-2" });
    expect(reviewData(p).late).toEqual([]);
    expect(p.getLedger().filter((r) => r.month === "2024-01")).toEqual(locked);
    expect(p.getLedger().map((r) => [r.month, r.account])).toEqual([
      ["2024-03", "bank-2"],
      ["2024-01", "bank"],
    ]);
  });

  it("opening the lock changes no row: the rows that differ wait for a review", () => {
    const p = setup();
    setLock(p, "2024-02");
    saveDraft(p, { rules: [rule("2", "Prisma", "kauppa")] });
    const before = p.getLedger();
    setLock(p, "");
    expect(p.getLedger()).toEqual(before);
    expect(category(p, "2024-01")).toBe("ruoka");
    expect(previewRecalc(p).changed.map((c) => c.after.month)).toEqual(["2024-01"]);
    recalcOpen(p);
    expect(category(p, "2024-01")).toBe("kauppa");
    expect(isEmptyDiff(previewRecalc(p))).toBe(true);
    expect(p.getSettings().held).toEqual({});
  });

  it("opening adds nothing to the uncategorised list: a waiting row keeps its class", () => {
    const p = setup();
    setLock(p, "2024-02");
    // the rule goes away while January is locked: the current rules would leave its row without a class
    saveDraft(p, { rules: [rule("2", "Lidl", "ruoka")] });
    expect(reviewData(p).uncategorized.map((r) => r.fields.date)).toEqual(["2024-03-10"]);
    setLock(p, "");
    expect(reviewData(p).uncategorized.map((r) => r.fields.date)).toEqual(["2024-03-10"]);
    recalcOpen(p);
    expect(
      reviewData(p)
        .uncategorized.map((r) => r.fields.date)
        .sort(),
    ).toEqual(["2024-01-10", "2024-03-10"]);
  });

  it("a save after opening changes only the rows it is about", () => {
    const p = setup();
    setLock(p, "2024-02");
    saveDraft(p, { rules: [rule("2", "Prisma", "kauppa")] });
    setLock(p, "");
    // a rule for another payee: the waiting Prisma row keeps its stored category
    saveDraft(p, { rules: [rule("2", "Prisma", "kauppa"), rule("3", "Lidl", "ruoka")] });
    expect(category(p, "2024-01")).toBe("ruoka");
    expect(Object.keys(p.getSettings().held)).toHaveLength(1);
    // a rule that changes the waiting row's result: its preview shows the row, and the save frees it
    const draft = { rules: [rule("2", "Prisma", "herkut")] };
    expect(previewDraft(p, draft).changed.map((c) => c.after.month)).toContain("2024-01");
    saveDraft(p, draft);
    expect(category(p, "2024-01")).toBe("herkut");
    expect(p.getSettings().held).toEqual({});
  });

  it("opening with nothing to update holds no row, and a lock keeps waiting rows as they are", () => {
    const p = setup();
    setLock(p, "2024-02");
    setLock(p, "");
    expect(p.getSettings().held).toEqual({});
    setLock(p, "2024-02");
    saveDraft(p, { rules: [rule("2", "Prisma", "kauppa")] });
    setLock(p, "");
    setLock(p, "2024-02");
    expect(p.getSettings().held).toEqual({});
    expect(category(p, "2024-01")).toBe("ruoka");
  });

  it("holds rows imported into a locked month as late rows until accepted", () => {
    const p = setup();
    setLock(p, "2024-02");
    importFile(p, "bank_2.csv", enc(["Päivä;Summa;Saaja", "20.2.2024;-9,00;Prisma", "20.4.2024;-3,00;Prisma"]), bank);
    rebuildLedger(p);
    const late = reviewData(p).late;
    expect(late.map((r) => r.fields.date)).toEqual(["2024-02-20"]);
    expect(p.getLedger().some((r) => r.date === "2024-02-20")).toBe(false);
    expect(p.getLedger().some((r) => r.date === "2024-04-20")).toBe(true);
    acceptLate(p, new Set([late[0]!.txId]));
    expect(p.getLedger().some((r) => r.date === "2024-02-20")).toBe(true);
    expect(reviewData(p).late).toEqual([]);
  });

  it("can leave a late row out", () => {
    const p = setup();
    setLock(p, "2024-02");
    importFile(p, "bank_2.csv", enc(["Päivä;Summa;Saaja", "20.2.2024;-9,00;Prisma"]), bank);
    rebuildLedger(p);
    ignoreLate(
      p,
      reviewData(p).late.map((r) => r.txId),
    );
    rebuildLedger(p);
    expect(reviewData(p).late).toEqual([]);
    expect(p.getLedger().some((r) => r.date === "2024-02-20")).toBe(false);
  });

  it("does not list uncategorised rows of locked months", () => {
    const p = setup();
    importFile(p, "bank_2.csv", enc(["Päivä;Summa;Saaja", "20.1.2024;-9,00;Lidl", "20.4.2024;-3,00;Lidl"]), bank);
    rebuildLedger(p);
    setLock(p, "2024-02");
    expect(reviewData(p).uncategorized.map((r) => r.fields.date)).toEqual(["2024-04-20"]);
  });
});

describe("rows that wait after the lock opened", () => {
  const LINES = ["Päivä;Summa;Saaja", "10.1.2024;-100,00;Prisma", "11.1.2024;-50,00;Lidl", "10.3.2024;-7,00;Prisma"];
  const half = (owner: string) => ({ start: "2024-01-01", end: "2024-12-31", account: "bank", share: 0.5, owner });
  const total = (p: Project) => Math.round(p.getLedger().reduce((sum, r) => sum + r.amount, 0) * 100) / 100;
  const tx = (p: Project, date: string) => p.getSourceRows().find((r) => r.fields.date === date)!.txId;
  const rowsOf = (p: Project, txId: string) => p.getLedger().filter((r) => r.txId === txId);

  function project(): Project {
    const p = Project.create(SQL);
    p.setSettings({ defaultOwner: "a" });
    p.setRules([rule("1", "Prisma", "ruoka"), rule("2", "Lidl", "ruoka")]);
    importFile(p, "bank.csv", enc(LINES), bank);
    rebuildLedger(p);
    return p;
  }

  /** January was locked while its account got a split, then opened. */
  function splitWhileLocked(): Project {
    const p = project();
    setLock(p, "2024-01");
    saveDraft(p, { splits: [half("a"), half("b")] });
    setLock(p, "");
    return p;
  }

  /** January was locked while its Prisma rule moved to another category, then opened. */
  function ruleWhileLocked(): Project {
    const p = project();
    setLock(p, "2024-01");
    saveDraft(p, { rules: [rule("1", "Prisma", "koti"), rule("2", "Lidl", "ruoka")] });
    setLock(p, "");
    return p;
  }

  it("a correction after a member split keeps the total: the old row and the new ones are never both there", () => {
    const p = splitWhileLocked();
    const id = tx(p, "2024-01-10");
    expect(total(p)).toBe(-157);
    setTransactionFix(p, id, { id: "1", txId: id, category: "herkut" });
    expect(total(p)).toBe(-157);
    expect(rowsOf(p, id).map((r) => [r.amount, r.category])).toEqual([[-100, "herkut"]]);
    recalcOpen(p);
    expect(total(p)).toBe(-157);
    expect(rowsOf(p, id).map((r) => [r.owner, r.amount, r.category])).toEqual([
      ["a", -50, "herkut"],
      ["b", -50, "herkut"],
    ]);
  });

  it("a rule saved with a preview frees the old row and the member rows together", () => {
    const p = splitWhileLocked();
    saveDraft(p, { rules: [rule("1", "Prisma", "koti"), rule("2", "Lidl", "ruoka")] });
    expect(total(p)).toBe(-157);
    expect(rowsOf(p, tx(p, "2024-01-10")).map((r) => r.amount)).toEqual([-50, -50]);
    // the other transaction still waits
    expect(rowsOf(p, tx(p, "2024-01-11")).map((r) => r.amount)).toEqual([-50]);
  });

  it("deletes a waiting transaction after a member split with all its rows", () => {
    const p = splitWhileLocked();
    const id = tx(p, "2024-01-10");
    expect(deleteTransaction(p, id)).toBe(true);
    expect(rowsOf(p, id)).toEqual([]);
    expect(total(p)).toBe(-57);
  });

  it("deletes a row that waits because it was left out as a duplicate while its month was locked", () => {
    const p = project();
    const id = tx(p, "2024-01-10");
    setLock(p, "2024-01");
    p.setDuplicateDecision(`other|${id}`, `drop:${id}`);
    setLock(p, "");
    expect(rowsOf(p, id)).toHaveLength(1);
    expect(deleteTransaction(p, id)).toBe(true);
    expect(rowsOf(p, id)).toEqual([]);
  });

  it("renaming the default member renames a waiting row, which goes on waiting", () => {
    const p = ruleWhileLocked();
    renameMember(p, "a", "Aino");
    expect(rowsOf(p, tx(p, "2024-01-10")).map((r) => [r.owner, r.category])).toEqual([["Aino", "ruoka"]]);
    expect(previewRecalc(p).changed.map((c) => c.fields)).toEqual([["category"]]);
  });

  it("renaming a member of a split renames the waiting rows and their ids", () => {
    const p = project();
    saveDraft(p, { splits: [half("a"), half("b")] });
    setLock(p, "2024-01");
    saveDraft(p, { rules: [rule("1", "Prisma", "koti"), rule("2", "Lidl", "ruoka")] });
    setLock(p, "");
    renameMember(p, "b", "Bea");
    const rows = rowsOf(p, tx(p, "2024-01-10")).sort((x, y) => x.owner.localeCompare(y.owner));
    expect(rows.map((r) => [r.owner, r.category])).toEqual([
      ["a", "ruoka"],
      ["Bea", "ruoka"],
    ]);
    const diff = previewRecalc(p);
    expect([diff.added, diff.removed]).toEqual([[], []]);
    expect(diff.changed.map((c) => c.fields)).toEqual([["category"], ["category"]]);
  });

  it("renaming a category renames a waiting row, which goes on waiting", () => {
    const p = ruleWhileLocked();
    p.setSettings({ categories: migrationList(p, []) });
    // the name the stored row has, then the name the current rule gives it
    renameCategory(p, { class: "menot", category: "ruoka", subCategory: "" }, "ruokaostokset");
    expect(rowsOf(p, tx(p, "2024-01-10")).map((r) => r.category)).toEqual(["ruokaostokset"]);
    renameCategory(p, { class: "menot", category: "koti", subCategory: "" }, "asuminen");
    expect(rowsOf(p, tx(p, "2024-01-10")).map((r) => r.category)).toEqual(["ruokaostokset"]);
    expect(previewRecalc(p).changed.map((c) => c.after.category)).toEqual(["asuminen"]);
  });

  it("a target added for a locked month goes on waiting when its category or member is renamed", () => {
    const p = project();
    p.setSettings({ categories: migrationList(p, []) });
    setLock(p, "2024-01");
    const target = {
      name: "Budjetti",
      start: "2024-01-01",
      end: "2024-01-31",
      owner: "a",
      class: "menot",
      category: "ruoka",
      subCategory: "",
      monthlyAmount: -200,
    };
    saveDraft(p, { targets: [target] });
    setLock(p, "");
    renameCategory(p, { class: "menot", category: "ruoka", subCategory: "" }, "ruokaostokset");
    renameMember(p, "a", "Aino");
    expect(p.getLedger().some((r) => r.rowType === "Target")).toBe(false);
    expect(previewRecalc(p).added.map((r) => [r.owner, r.category])).toEqual([["Aino", "ruokaostokset"]]);
  });

  it("a file profile that maps one more column does not free a waiting row: its old class stays until the review", () => {
    const p = ruleWhileLocked();
    const id = tx(p, "2024-01-10");
    updateProfile(p, { ...bank, columns: { ...bank.columns, info: ["Saaja"] } });
    expect(rowsOf(p, id).map((r) => [r.category, r.info])).toEqual([["ruoka", ""]]);
    // a row that did not wait takes the change at once
    expect(rowsOf(p, tx(p, "2024-01-11")).map((r) => r.info)).toEqual(["Lidl"]);
    expect(previewRecalc(p).changed.map((c) => [...c.fields].sort())).toEqual([["category", "info"]]);
    recalcOpen(p);
    expect(rowsOf(p, id).map((r) => [r.category, r.info])).toEqual([["koti", "Prisma"]]);
  });

  it("the amount of a row that waits for a split cannot be corrected: each member would get all of it", () => {
    const p = splitWhileLocked();
    const row = (date: string) => rowsOf(p, tx(p, date))[0]!;
    expect(row("2024-01-10").split).toBe(false);
    expect(canFixAmount(p, row("2024-01-10"))).toBe(false);
    expect(canFixAmount(p, row("2024-03-10"))).toBe(false); // split already
    const other = ruleWhileLocked();
    expect(canFixAmount(other, rowsOf(other, tx(other, "2024-01-10"))[0]!)).toBe(true); // waits for its class only
    expect(canFixAmount(other, rowsOf(other, tx(other, "2024-03-10"))[0]!)).toBe(true);
  });

  it("making another member the default moves no row, a waiting one neither", () => {
    const p = ruleWhileLocked();
    const before = p.getLedger();
    makeDefaultMember(p, "b");
    expect(p.getSettings().defaultOwner).toBe("b");
    expect(p.getLedger()).toEqual(before);
  });

  describe("a row whose date moved over the lock", () => {
    const dated = defaultProfile({ ...bank, columns: { ...bank.columns, date: "Kirjattu" } });
    const byOther = { ...dated, columns: { ...dated.columns, date: "Maksettu" } };
    /** One row booked in February and paid in January. */
    function moved(first: SourceProfile, then: SourceProfile): Project {
      const p = Project.create(SQL);
      p.setSettings({ defaultOwner: "a" });
      p.setRules([rule("1", "Prisma", "ruoka")]);
      const lines = ["Kirjattu;Maksettu;Summa;Saaja", "1.2.2024;31.1.2024;-100,00;Prisma", "10.1.2024;10.1.2024;-16,00;Prisma"];
      importFile(p, "bank.csv", enc(lines), first);
      rebuildLedger(p);
      setLock(p, "2024-02");
      updateProfile(p, then);
      return p;
    }

    it("to a month that stays locked stays where it was stored, also when the changes are accepted", () => {
      const p = moved(dated, byOther);
      const id = p.getSourceRows()[0]!.txId;
      setLock(p, "2024-01");
      expect(total(p)).toBe(-116);
      expect(isEmptyDiff(previewRecalc(p))).toBe(true);
      recalcOpen(p);
      expect(total(p)).toBe(-116);
      expect(rowsOf(p, id).map((r) => r.month)).toEqual(["2024-02"]);
      expect(reviewData(p).late).toEqual([]);
      setLock(p, "");
      expect(rowsOf(p, id).map((r) => r.month)).toEqual(["2024-02"]);
      recalcOpen(p);
      expect(total(p)).toBe(-116);
      expect(rowsOf(p, id).map((r) => r.month)).toEqual(["2024-01"]);
    });

    it("from a month that stays locked is not added a second time, and accepting the changes works", () => {
      const p = moved(byOther, dated);
      const id = p.getSourceRows()[0]!.txId;
      setLock(p, "2024-01");
      recalcOpen(p);
      expect(total(p)).toBe(-116);
      expect(rowsOf(p, id).map((r) => r.month)).toEqual(["2024-01"]);
      // its stored row is locked, whatever date its source row has now
      expect(deleteTransaction(p, id)).toBe(false);
      expect(bulkFix(p, [id], { description: "Kauppa Malli" })).toMatchObject({ changed: 0, locked: 1 });
      expect(setTransactionFix(p, id, { id: "1", txId: id, category: "koti" })).toEqual(["1"]);
    });
  });
});

describe("fixes and the lock", () => {
  it("takes fix changes that touch a locked month back to the stored fix, and keeps the others", async () => {
    const { withoutLockedFixChanges } = await import("./service");
    const p = setup();
    const jan = p.getLedger().find((r) => r.month === "2024-01")!;
    const mar = p.getLedger().find((r) => r.month === "2024-03")!;
    p.setFixes([
      { id: "1", txId: jan.txId, category: "stored" },
      { id: "2", txId: jan.txId, description: "stored too" },
    ]);
    setLock(p, "2024-02");
    const draft = [
      { id: "1", txId: jan.txId, category: "edited" },
      { id: "3", txId: mar.txId, category: "open month" },
      { id: "4", txId: jan.txId, category: "new, locked" },
    ];
    const { fixes, kept } = withoutLockedFixChanges(p, draft);
    expect(kept.sort()).toEqual(["1", "2", "4"]);
    expect(fixes).toEqual([
      { id: "1", txId: jan.txId, category: "stored" },
      { id: "3", txId: mar.txId, category: "open month" },
      { id: "2", txId: jan.txId, description: "stored too" },
    ]);
    // nothing touches the lock: the draft goes through as it is
    expect(withoutLockedFixChanges(p, p.getFixes())).toEqual({ fixes: p.getFixes(), kept: [] });
  });

  it("refuses fix changes that touch a locked month", async () => {
    const { lockedFixChanges } = await import("./service");
    const p = setup();
    setLock(p, "2024-02");
    const jan = p.getLedger().find((r) => r.month === "2024-01")!;
    const mar = p.getLedger().find((r) => r.month === "2024-03")!;
    expect(lockedFixChanges(p, [{ id: "1", txId: jan.txId, category: "x" }])).toEqual(["1"]);
    expect(lockedFixChanges(p, [{ id: "1", txId: mar.txId, category: "x" }])).toEqual([]);
    expect(lockedFixChanges(p, [{ id: "1", txId: mar.txId, date: "2024-01-05" }])).toEqual(["1"]);
    // the stored fix is on a locked row, and the draft has another fix with the same id on an open row
    p.setFixes([{ id: "1", txId: jan.txId, category: "stored" }]);
    expect(lockedFixChanges(p, [{ id: "1", txId: mar.txId, category: "x" }])).toEqual(["1"]);
  });
});
