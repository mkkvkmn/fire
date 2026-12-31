// Tests for the review and profile operations on a project.
import type { SqlJsStatic } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { txId, contentHash } from "../engine/ids";
import { decisionKey } from "../engine/duplicates";
import { defaultProfile } from "../engine/profiles";
import { Project } from "../storage/project";
import { loadSqlJs } from "../storage/sqljs";
import {
  decideDuplicates,
  deleteFix,
  importFile,
  members,
  newerRow,
  rebuildLedger,
  renameMember,
  reviewData,
  saveDraft,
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
  columns: { date: "Päivä", amount: "Summa", description: ["Saaja"], info: ["Viesti"] },
});
const enc = (lines: string[]) => new TextEncoder().encode(lines.join("\n"));
const FILE = enc(["Päivä;Summa;Saaja;Viesti;Arkisto", "1.2.2024;-5,00;Prisma;ruoka;A1", "3.2.2024;2000;Palkka;;A2", "x;1;Rikki;;A3"]);

function setup(): Project {
  const p = Project.create(SQL);
  p.setSettings({ defaultOwner: "a" });
  importFile(p, "bank.csv", FILE, bank);
  rebuildLedger(p);
  return p;
}

/** Two exports of one account: rows 1 to 4 and rows 3 to 6. */
function overlapping(): Project {
  const p = Project.create(SQL);
  const lines = [1, 2, 3, 4, 5, 6].map((n) => `${n}.2.2024;-${n},00;Kauppa ${n};`);
  importFile(p, "bank_1.csv", enc(["Päivä;Summa;Saaja;Viesti", ...lines.slice(0, 4)]), bank);
  importFile(p, "bank_2.csv", enc(["Päivä;Summa;Saaja;Viesti", ...lines.slice(2)]), bank);
  rebuildLedger(p);
  return p;
}
const total = (p: Project) => p.getLedger().reduce((s, r) => s + r.amount, 0);

describe("review", () => {
  it("lists uncategorised and invalid rows", () => {
    const d = reviewData(setup());
    expect(d.uncategorized.map((r) => r.fields.description)).toEqual(["Prisma", "Palkka"]);
    expect(d.invalid.map((r) => r.fields.description)).toEqual(["Rikki"]);
  });

  it("clears a row once a rule covers it", () => {
    const p = setup();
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
    expect(reviewData(p).uncategorized.map((r) => r.fields.description)).toEqual(["Palkka"]);
    expect(p.getLedger().find((r) => r.description === "Prisma")?.category).toBe("ruoka");
  });

  it("drops a row decided to be a duplicate and keeps rows decided to be distinct", () => {
    const p = setup();
    importFile(p, "bank_new.csv", enc(["Päivä;Summa;Saaja;Viesti", "1.2.2024;-5,00;Prisma;ruoka"]), bank);
    rebuildLedger(p);
    const groups = reviewData(p).duplicateGroups;
    expect(groups).toHaveLength(1);
    const newer = newerRow(p, groups[0]!);
    decideDuplicates(p, groups[0]!, new Set([newer.txId]));
    expect(reviewData(p).duplicateGroups).toEqual([]);
    expect(p.getLedger().filter((r) => r.description === "Prisma")).toHaveLength(1);
  });

  it("takes the row of the file imported last as the newer one, whatever the file names", () => {
    const p = setup();
    importFile(p, "a_later.csv", enc(["Päivä;Summa;Saaja;Viesti", "1.2.2024;-5,00;Prisma;ruoka"]), bank);
    const [group] = reviewData(p).duplicateGroups;
    expect(newerRow(p, group!).sourceFile).toBe("a_later.csv");
    expect(newerRow(p, [...group!].reverse()).sourceFile).toBe("a_later.csv");
  });

  it("takes the newer row by its file, also when the bank uses one file name for every export", () => {
    const p = setup();
    importFile(p, "other.csv", enc(["Päivä;Summa;Saaja;Viesti", "1.2.2024;-5,00;Prisma;ruoka"]), bank);
    importFile(p, "bank.csv", enc(["Päivä;Summa;Saaja;Viesti;Arkisto", "9.2.2024;-9,00;Kioski;;A9"]), bank);
    const [group] = reviewData(p).duplicateGroups;
    expect(newerRow(p, group!).sourceFile).toBe("other.csv");
  });

  it("keeps a row that an old decision left out as a duplicate of a row in the same file", () => {
    const p = setup();
    // the same file with one more row; it looks like a stored row but differs in a column
    const grown = enc([...new TextDecoder().decode(FILE).split("\n"), "1.2.2024;-5,00;Prisma;ruoka;A4"]);
    importFile(p, "bank.csv", grown, bank);
    const [first, second] = p.getSourceRows().filter((r) => r.fields.description === "Prisma");
    // what Tuonti stored before rows of one file stopped counting as possible duplicates
    p.setDuplicateDecision(decisionKey(first!.txId, second!.txId), `drop:${second!.txId}`);
    rebuildLedger(p);
    expect(p.getLedger().filter((r) => r.description === "Prisma")).toHaveLength(2);
    expect(reviewData(p).duplicateGroups).toEqual([]);
  });

  it("lists and deletes fixes that match no row", () => {
    const p = setup();
    p.setFixes([{ id: "f1", txId: "gone-1", class: "pois" }]);
    expect(reviewData(p).failedFixes.map((f) => f.id)).toEqual(["f1"]);
    deleteFix(p, "f1");
    expect(reviewData(p).failedFixes).toEqual([]);
  });
});

describe("profile edits", () => {
  it("re-derives fields for a mapping change without re-reading", () => {
    const p = setup();
    const ids = p.getSourceRows().map((r) => r.txId);
    const res = updateProfile(p, { ...bank, columns: { ...bank.columns, description: ["Saaja", "Arkisto"] } });
    expect(res.reread).toBe(0);
    expect(p.getSourceRows().map((r) => r.txId)).toEqual(ids);
    expect(p.getLedger().some((r) => r.description === "Prisma A1")).toBe(true);
  });

  it("re-reads stored files when a read option changes", () => {
    const p = Project.create(SQL);
    const wrong = { ...bank, delimiter: "," };
    expect(() => importFile(p, "bank.csv", FILE, wrong)).toThrow(/missing columns/);
    importFile(p, "bank.csv", FILE, bank);
    const res = updateProfile(p, { ...bank, delimiter: "auto" });
    expect(res.reread).toBe(1);
    expect(p.getSourceRows()).toHaveLength(3);
  });

  it.each([
    ["account name", { account: "bank-2" }],
    ["separator", { delimiter: "auto" }],
    ["account name and separator", { account: "bank-2", delimiter: "auto" }],
  ])("counts the rows that two files share once after a new %s", (_, change) => {
    const p = overlapping();
    const ids = p.getSourceRows().map((r) => r.txId);
    updateProfile(p, { ...bank, ...change });
    expect(p.getSourceRows().map((r) => r.txId)).toEqual(ids);
    expect(p.getLedger()).toHaveLength(6);
    expect(total(p)).toBe(-21);
  });

  it.each(["bank", "card"])(
    "a new account name that another profile has keeps every row, also when the files of %s are read again",
    (id) => {
      const p = overlapping();
      const card = { ...bank, id: "card", name: "card", filePattern: "card", account: "card" };
      const lines = [3, 4, 5, 6, 7].map((n) => `${n}.2.2024;-${n},00;Kauppa ${n};`);
      importFile(p, "card.csv", enc(["Päivä;Summa;Saaja;Viesti", ...lines]), card);
      p.setFixes(p.getSourceRows().map((r, i) => ({ id: String(i), txId: r.txId, category: "ruoka" })));
      rebuildLedger(p);
      const ids = p.getSourceRows().map((r) => r.txId);
      updateProfile(p, { ...card, account: "bank" });
      expect(total(p)).toBe(-46);
      // no two rows are the same occurrence
      expect(new Set(p.getSourceRows().map((r) => `${r.contentHash}-${r.occurrence}`)).size).toBe(ids.length);
      const same = p.getProfiles().find((x) => x.id === id)!;
      expect(updateProfile(p, { ...same, delimiter: "auto" }).orphanedFixes).toBe(0);
      expect(p.getSourceRows().map((r) => r.txId)).toEqual(ids);
      expect(total(p)).toBe(-46);
      // a later export with the same rows adds none
      expect(importFile(p, "bank_3.csv", enc(["Päivä;Summa;Saaja;Viesti", ...lines]), p.getProfiles()[0]!).added).toBe(0);
    },
  );

  it("reading a file again keeps its order when only some of its rows change", () => {
    const p = Project.create(SQL);
    // read as windows-1252 only the rows with an ä change; the header has none
    const file = enc([
      "Pvm;Summa;Saaja;Viesti",
      "1.2.2024;-1,00;Äiti;",
      "2.2.2024;-2,00;Prisma;",
      "3.2.2024;-3,00;Pää;",
      "4.2.2024;-4,00;Lidl;",
    ]);
    const plain = { ...bank, columns: { ...bank.columns, date: "Pvm" } };
    importFile(p, "bank.csv", file, plain);
    updateProfile(p, { ...plain, encoding: "windows-1252" });
    expect(p.getRawColumns(p.getSourceFiles()[0]!.id).map((c) => c.Summa)).toEqual(["-1,00", "-2,00", "-3,00", "-4,00"]);
  });

  it("finds a row again that was stored when an Excel error was still read as its number", () => {
    const p = Project.create(SQL);
    const book = (rows: XLSX.CellObject[][]) => {
      const sheet: XLSX.WorkSheet = { "!ref": `A1:D${rows.length}` };
      rows.forEach((r, i) => r.forEach((c, j) => (sheet[XLSX.utils.encode_cell({ r: i, c: j })] = c)));
      return new Uint8Array(XLSX.write({ SheetNames: ["s"], Sheets: { s: sheet } }, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    };
    const s = (v: string): XLSX.CellObject => ({ t: "s", v });
    const line = (day: number): XLSX.CellObject[] => [s(`${day}.2.2024`), s(`-${day},00`), s("Kioski"), { t: "e", v: 0x2a }];
    const head = ["Päivä", "Summa", "Saaja", "Viesti"].map(s);
    importFile(p, "bank.xlsx", book([head, line(1)]), bank);
    // the row as an older version stored it
    const [row] = p.getSourceRows();
    const columns = { ...row!.columns, Viesti: "42" };
    const hash = contentHash("bank", columns);
    const file = p.getSourceFiles()[0]!.id;
    p.deleteRawRows(file);
    p.addRawRows(file, [{ ...row!, columns, contentHash: hash, txId: txId(hash, 1) }]);
    const before = p.getSourceRows();
    expect(importFile(p, "bank.xlsx", book([head, line(1), line(2)]), bank)).toMatchObject({ added: 1, alreadyImported: 1 });
    updateProfile(p, { ...bank, encoding: "utf-8" });
    expect(p.getSourceRows()[0]).toEqual(before[0]);
    expect(p.getSourceRows()).toHaveLength(2);
  });

  it("reading the files again takes no row that another profile of the account brought", () => {
    const p = overlapping();
    const other = { ...bank, id: "other", name: "other", filePattern: "other" };
    importFile(p, "other.csv", enc(["Päivä;Summa;Saaja;Viesti", "6.2.2024;-6,00;Kauppa 6;", "7.2.2024;-7,00;Kauppa 7;"]), other);
    rebuildLedger(p);
    expect(total(p)).toBe(-28);
    updateProfile(p, { ...other, delimiter: "auto" });
    expect(total(p)).toBe(-28);
    updateProfile(p, { ...bank, delimiter: "auto" });
    expect(total(p)).toBe(-28);
  });

  it("reading the files again leaves one of the rows that an older version stored twice", () => {
    const p = overlapping();
    const twice = p.getSourceRows().slice(2, 4);
    p.addRawRows(
      p.getSourceFiles()[1]!.id,
      twice.map((r) => ({ ...r, occurrence: 2, txId: `${r.contentHash}-2` })),
    );
    rebuildLedger(p);
    expect(total(p)).toBe(-28);
    updateProfile(p, { ...bank, delimiter: "auto" });
    expect(total(p)).toBe(-21);
  });

  it("a new account name keeps corrections and duplicate decisions, and a later export still finds its rows", () => {
    const p = setup();
    importFile(p, "bank_new.csv", enc(["Päivä;Summa;Saaja;Viesti", "1.2.2024;-5,00;Prisma;ruoka"]), bank);
    const group = reviewData(p).duplicateGroups[0]!;
    decideDuplicates(p, group, new Set([group[1]!.txId]));
    const pay = p.getSourceRows().find((r) => r.fields.description === "Palkka")!;
    p.setFixes([{ id: "f1", txId: pay.txId, category: "palkka" }]);
    const renamed = { ...bank, account: "bank-2" };
    expect(updateProfile(p, renamed)).toEqual({ reread: 0, orphanedFixes: 0 });
    expect(reviewData(p).duplicateGroups).toEqual([]);
    expect(p.getLedger().map((r) => [r.account, r.description, r.category])).toEqual([
      ["bank-2", "Palkka", "palkka"],
      ["bank-2", "Prisma", ""],
    ]);
    // the same rows in a longer export: only the new one is added
    const grown = enc([...new TextDecoder().decode(FILE).split("\n"), "9.2.2024;-7,00;Kioski;;A4"]);
    expect(importFile(p, "bank.csv", grown, renamed)).toMatchObject({ added: 1, alreadyImported: 3 });
    // and they keep their ids when the files are read again
    const ids = p.getSourceRows().map((r) => r.txId);
    updateProfile(p, { ...renamed, delimiter: "auto" });
    expect(p.getSourceRows().map((r) => r.txId)).toEqual(ids);
  });
});

describe("members", () => {
  it("lists the default member first and renames a member everywhere", () => {
    const p = setup();
    p.setSplits([{ start: "2024-01-01", end: "2024-12-31", account: "bank", share: 0.5, owner: "b" }]);
    rebuildLedger(p);
    expect(members(p)).toEqual(["a", "b"]);
    renameMember(p, "b", "Bea");
    expect(members(p)).toEqual(["a", "Bea"]);
    expect(p.getSplits()[0]!.owner).toBe("Bea");
    renameMember(p, "a", "Aino");
    expect(p.getSettings().defaultOwner).toBe("Aino");
  });
});
