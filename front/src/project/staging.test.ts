// Tests for the staged import: nothing reaches the project before commit, and commit stores the
// rows, staged korjaukset and decisions.
import type { SqlJsStatic } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { defaultProfile } from "../engine/profiles";
import { Project } from "../storage/project";
import { loadSqlJs } from "../storage/sqljs";
import { importFile, rebuildLedger, reviewData, saveDraft } from "./service";
import { Staging } from "./staging";

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await loadSqlJs();
});

const bank = defaultProfile({
  id: "bank",
  name: "bank",
  filePattern: "bank",
  delimiter: ";",
  columns: { date: "Päivä", amount: "Summa", description: ["Saaja"], info: ["Viesti"] },
});
const enc = (lines: string[]) => new TextEncoder().encode(lines.join("\n"));
const FILE = enc(["Päivä;Summa;Saaja;Viesti", "1.2.2024;-5,00;Prisma;ruoka", "3.2.2024;2000;Palkka;"]);

function project(): Project {
  const p = Project.create(SQL);
  p.setSettings({ defaultOwner: "a" });
  p.setProfiles([bank]);
  return p;
}

describe("staging", () => {
  it("matches the file profile by name and keeps rows out of the project until commit", () => {
    const p = project();
    const s = new Staging();
    s.add(p, [
      { name: "bank_2024.csv", bytes: FILE },
      { name: "card.csv", bytes: FILE },
    ]);
    expect(s.files.map((f) => [f.name, f.profileId, f.recognised, f.rows.length])).toEqual([
      ["bank_2024.csv", "bank", true, 2],
      ["card.csv", "", false, 0],
    ]);
    expect(s.openFiles().map((f) => f.name)).toEqual(["card.csv"]);
    expect(p.getSourceRows()).toEqual([]);
    expect(s.preview(p).uncategorized.map((r) => r.fields.description)).toEqual(["Prisma", "Palkka"]);
  });

  it("shows a new rule in the preview and commits rows and staged korjaukset", () => {
    const p = project();
    const s = new Staging();
    s.add(p, [{ name: "bank.csv", bytes: FILE }]);
    saveDraft(p, {
      rules: [
        {
          id: "1",
          account: "",
          description: "Prisma",
          info: "",
          amount: "neg",
          class: "menot",
          category: "ruoka",
          subCategory: "",
        },
      ],
    });
    expect(s.preview(p).uncategorized.map((r) => r.fields.description)).toEqual(["Palkka"]);
    const pay = s.stagedRows().find((r) => r.fields.description === "Palkka")!;
    s.setFix({ id: "k1", txId: pay.txId, class: "tulot", category: "ansiotulot" });
    expect(s.preview(p).rows.find((r) => r.txId === pay.txId)?.category).toBe("ansiotulot");

    const res = s.commit(p);
    expect(res).toMatchObject({ files: 1, rows: 2, fixes: 1 });
    expect(s.empty).toBe(true);
    expect(p.getFixes().map((f) => f.id)).toEqual(["k1"]);
    expect(
      p
        .getLedger()
        .map((r) => r.category)
        .sort(),
    ).toEqual(["ansiotulot", "ruoka"]);
  });

  it("skips rows the project already has and leaves out possible duplicates unless kept", () => {
    const p = project();
    importFile(p, "bank_old.csv", FILE, bank);
    rebuildLedger(p);
    const s = new Staging();
    // Same rows again (skipped) and one row that looks like a stored one but differs in its columns.
    s.add(p, [{ name: "bank_new.csv", bytes: enc(["Päivä;Summa;Saaja;Viesti;Arkisto", "1.2.2024;-5,00;Prisma;ruoka;X9"]) }]);
    const prev = s.preview(p);
    expect(prev.duplicates).toHaveLength(1);
    const res = s.commit(p);
    expect(res.duplicatesLeftOut).toBe(1);
    expect(p.getLedger().filter((r) => r.description === "Prisma")).toHaveLength(1);
  });

  it("re-imports a file that got more rows: only the new rows are added, under the same name", () => {
    const p = project();
    importFile(p, "bank.csv", FILE, bank);
    rebuildLedger(p);
    const s = new Staging();
    // the same file with two rows added; one looks like a stored row (same day, amount and payee)
    const grown = enc([...new TextDecoder().decode(FILE).split("\n"), "1.2.2024;-5,00;Prisma;kahvi", "9.2.2024;-7,50;Kioski;"]);
    s.add(p, [{ name: "bank.csv", bytes: grown }]);
    expect(s.files.map((f) => [f.rows.length, f.already])).toEqual([[2, 2]]);
    expect(s.preview(p).duplicates).toEqual([]);
    expect(s.commit(p)).toMatchObject({ files: 1, rows: 2, duplicatesLeftOut: 0 });
    expect(p.getLedger()).toHaveLength(4);
    expect(p.getLedger().filter((r) => r.description === "Prisma")).toHaveLength(2);
    // a third import of the same grown file adds nothing
    s.add(p, [{ name: "bank.csv", bytes: grown }]);
    expect(s.files.map((f) => [f.rows.length, f.already])).toEqual([[0, 4]]);
  });

  it("replaces a staged file when a file of the same name is added again (a corrected copy)", () => {
    const p = project();
    const s = new Staging();
    const bad = enc(["Päivä;Summa;Saaja;Viesti", "31.20.2024;-5,00;Prisma;ruoka", "3.2.2024;2000;Palkka;"]);
    s.add(p, [
      { name: "bank.csv", bytes: bad },
      { name: "bank_other.csv", bytes: enc(["Päivä;Summa;Saaja;Viesti", "4.2.2024;-1,00;Kioski;"]) },
    ]);
    const pay = s.stagedRows().find((r) => r.fields.description === "Palkka")!;
    const gone = s.stagedRows().find((r) => r.fields.description === "Prisma")!;
    s.setFix({ id: "k1", txId: pay.txId, class: "tulot", category: "ansiotulot" });
    s.setFix({ id: "k2", txId: gone.txId, class: "menot", category: "ruoka" });
    s.add(p, [{ name: "bank.csv", bytes: FILE }]);
    // the corrected copy takes the place of the first one; the other file stays
    expect(s.files.map((f) => [f.name, f.rows.length, f.problems.length])).toEqual([
      ["bank.csv", 2, 0],
      ["bank_other.csv", 1, 0],
    ]);
    // a korjaus stays when its row is in the new copy too, and goes with a row that is not
    expect(s.fixes.map((f) => f.id)).toEqual(["k1"]);
    expect(s.commit(p)).toMatchObject({ files: 2, rows: 3 });
  });

  it("leaves out a stored unreadable row when its file is imported again without it (the corrected file)", () => {
    const p = project();
    const bad = enc(["Päivä;Summa;Saaja;Viesti", "31.20.2024;-5,00;Prisma;ruoka", "3.2.2024;2000;Palkka;"]);
    importFile(p, "bank.csv", bad, bank);
    rebuildLedger(p);
    expect(reviewData(p).invalid).toHaveLength(1);
    const s = new Staging();
    // the same broken file again: the row is still in it, so it stays to be decided
    s.add(p, [{ name: "bank.csv", bytes: bad }]);
    expect(s.supersededInvalid(p)).toEqual([]);
    // the corrected file: the broken row is not in it any more
    s.add(p, [{ name: "bank.csv", bytes: FILE }]);
    expect(s.supersededInvalid(p)).toEqual(reviewData(p).invalid.map((r) => r.txId));
    // a file with another name says nothing about it
    const other = new Staging();
    other.add(p, [{ name: "bank_2.csv", bytes: FILE }]);
    expect(other.supersededInvalid(p)).toEqual([]);
    expect(s.commit(p)).toMatchObject({ files: 1, rows: 1 });
    expect(reviewData(p).invalid).toEqual([]);
    expect(
      p
        .getLedger()
        .map((r) => r.description)
        .sort(),
    ).toEqual(["Palkka", "Prisma"]);
  });

  it("counts the rows two staged files share apart from the rows the project has", () => {
    const p = project();
    const head = "Päivä;Summa;Saaja;Viesti";
    const jan = enc([head, "1.1.2024;-1,00;Kioski;a", "1.2.2024;-2,00;Kioski;b", "1.3.2024;-3,00;Kioski;c"]);
    const feb = enc([head, "1.2.2024;-2,00;Kioski;b", "1.3.2024;-3,00;Kioski;c", "1.4.2024;-4,00;Kioski;d"]);
    const s = new Staging();
    s.add(p, [
      { name: "bank_a.csv", bytes: jan },
      { name: "bank_b.csv", bytes: feb },
    ]);
    const [a, b] = s.files;
    expect([a!.rows.length, a!.already, a!.overlap]).toEqual([3, 0, 0]);
    expect([b!.rows.length, b!.already, b!.overlap]).toEqual([1, 0, 2]);
    expect(s.alreadyRows()).toEqual([]);
    // every file's rows add up, and each shared row is staged once
    expect(b!.rows.length + b!.already + b!.overlap).toBe(3);
    expect(s.stagedRows().map((r) => r.fields.info)).toEqual(["a", "b", "c", "d"]);
    // commit stores each row once
    expect(s.commit(p)).toMatchObject({ files: 2, rows: 4 });
    // staged again after the commit, every row is the project's, none is a shared one
    const again = new Staging();
    again.add(p, [{ name: "bank_b.csv", bytes: feb }]);
    expect([again.files[0]!.rows.length, again.files[0]!.already, again.files[0]!.overlap]).toEqual([0, 3, 0]);
  });

  it("adds late rows to a locked month unless skipped", () => {
    const p = project();
    p.setSettings({ lockedThrough: "2024-02" });
    const s = new Staging();
    s.add(p, [{ name: "bank.csv", bytes: FILE }]);
    expect(s.preview(p).late).toHaveLength(2);
    const skip = s.stagedRows().find((r) => r.fields.description === "Palkka")!;
    s.skipLate.add(skip.txId);
    const res = s.commit(p);
    expect(res.late).toBe(1);
    expect(p.getLedger().map((r) => r.description)).toEqual(["Prisma"]);
  });
});

describe("a staged file with rows in another currency", () => {
  it("counts them per currency, and imports them as before", () => {
    const p = project();
    const s = new Staging();
    s.add(p, [
      {
        name: "bank_usd.csv",
        bytes: enc(["Päivä;Summa;Saaja;Viesti;Valuutta", "1.2.2024;-5,00;Prisma;ruoka;EUR", "3.2.2024;-9,00;Shop;;USD"]),
      },
    ]);
    expect(s.files[0]!.foreign).toEqual([{ currency: "USD", rows: 1 }]);
    expect(s.commit(p)).toMatchObject({ files: 1, rows: 2 });
  });
});
