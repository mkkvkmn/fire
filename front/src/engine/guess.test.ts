// Tests for presets, profile guessing, rule drafts and project-wide duplicate groups.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { amountMatchOf, categorizeRow, compileRules, escapeRegex, ruleFromRow } from "./categorize";
import { decisionKey, findDuplicateGroups } from "./duplicates";
import { guessDateFormat, guessDecimal, guessProfile, patternFromFileName, readsBothWays } from "./guess";
import { PRESETS } from "./presets";
import { matchProfile } from "./profiles";
import { readSourceRows, readTable } from "./read";
import { SOURCE_DIR, readBytes, sampleFiles, sampleProfiles } from "./testing/sampleData";
import type { SourceRow } from "./types";

describe("presets", () => {
  it("equal the v2 sample profiles they replace", () => {
    const pick = (p: (typeof PRESETS)[number]) => ({
      columns: p.columns,
      delimiter: p.delimiter,
      dateFormats: p.dateFormats,
      account: p.account,
    });
    for (const v2 of sampleProfiles()) {
      const preset = PRESETS.find((p) => p.account === v2.account || (v2.account === "nordnet_salkkuraportti" && p.preprocessor));
      if (!preset) continue;
      expect(pick(preset)).toEqual(pick(v2));
    }
    expect(PRESETS.filter((p) => p.id !== "preset-fire-standard")).toHaveLength(6);
  });

  it("read the sample files to the same fields as the v2 profiles", () => {
    for (const f of sampleFiles()) {
      if (f.profile.account === "nordnet_salkkuraportti") continue;
      const preset = matchProfile(f.fileName, PRESETS);
      if (!preset) continue;
      const a = readSourceRows(f.fileName, f.table, f.profile).rows.map((r) => r.fields);
      const b = readSourceRows(f.fileName, f.table, preset).rows.map((r) => r.fields);
      expect(b).toEqual(a);
    }
  });

  it("reads a file in fire's own CSV form, with the account from its column", () => {
    const text = "date,account,amount,description,info\n2024-02-01,cash,-5.00,Corner Shop,food\n2024-02-02,savings,1200.50,Deposit,";
    const preset = matchProfile("fire_2024.csv", PRESETS)!;
    expect(preset.id).toBe("preset-fire-standard");
    const table = readTable("fire_2024.csv", new TextEncoder().encode(text), preset);
    expect(readSourceRows("fire_2024.csv", table, preset).rows.map((r) => r.fields)).toEqual([
      { date: "2024-02-01", account: "cash", description: "Corner Shop", info: "food", amount: -5 },
      { date: "2024-02-02", account: "savings", description: "Deposit", info: "", amount: 1200.5 },
    ]);
  });

  it("reads the raw Nordnet report through the preprocessor", () => {
    const preset = PRESETS.find((p) => p.preprocessor === "nordnet-portfolio")!;
    const bytes = readBytes(join(SOURCE_DIR, "for_preprocessors/nordnet/nordnet_salkkuraportti.csv"));
    const rows = readSourceRows("nordnet_salkkuraportti.csv", readTable("nordnet_salkkuraportti.csv", bytes, preset), preset).rows;
    expect(rows).toHaveLength(80);
  });
});

describe("guessing a profile", () => {
  it("guesses date formats and decimal separators", () => {
    expect(guessDateFormat(["1.6.2023", "29.12.2023"])).toBe("%d.%m.%Y");
    expect(guessDateFormat(["2024/01/24"])).toBe("%Y/%m/%d");
    expect(guessDateFormat(["2023-03-31 22:28:30.234000", "2023-03-30 00:00:00"])).toBe("%Y-%m-%d %H:%M:%S.%f|%Y-%m-%d %H:%M:%S");
    expect(guessDateFormat(["hello"])).toBeNull();
    expect(guessDecimal(["-22,04", "100"])).toBe(",");
    expect(guessDecimal(["-11.65", "-0.99"])).toBe(".");
  });

  it("maps the sample bank exports like their v2 profiles", () => {
    for (const name of ["s-pankki_2023_07-2023_12.csv", "nordea.csv", "luottokortti.xlsx", "osingot-2023-2024.csv"]) {
      const f = sampleFiles().find((x) => x.fileName === name)!;
      const g = guessProfile(f.table);
      expect([name, g.columns.date, g.columns.amount]).toEqual([name, f.profile.columns.date, f.profile.columns.amount]);
      const rows = readSourceRows(name, f.table, { ...f.profile, ...g }).rows;
      expect(rows.every((r) => r.fields.date !== null && r.fields.amount !== null)).toBe(true);
    }
  });

  describe("the thousands separator", () => {
    const table = (amounts: string[]) => ({ headers: ["Päivä", "Summa", "Saaja"], rows: amounts.map((a) => ["1.2.2024", a, "Kauppa"]) });
    const guess = (...amounts: string[]) => guessProfile(table(amounts));

    it.each([
      [["1.234,56", "-5,00"], ",", "."],
      [["1,234.56", "-2,000.00", "-5.00"], ".", ","],
      [["1.234", "-5,00"], ",", "."],
      [["1.234.567", "-500"], ",", "."],
      [["1.234", "-2.000", "-500"], ",", "."],
      [["1,234", "\u22122,000", "-500"], ".", ","],
    ])("is found when the values show it: %j", (amounts, decimal, thousands) => {
      expect(guess(...amounts)).toMatchObject({ columns: { amount: "Summa" }, decimalSeparator: decimal, thousandsSeparator: thousands });
    });

    it.each([[["1.234", "5.678"]], [["1.234", "12.50"]], [["1.234", "5,678"]], [["0.500", "2"]], [["1.234", "1500"]], [["-5,00", "100"]]])(
      "is none when they do not: %j",
      (amounts) => {
        expect(guess(...amounts).thousandsSeparator).toBe("");
      },
    );

    it.each([
      // it can be so: the chosen format stays
      [["1.234", "5.678"], ",", ".", ",", "."],
      [["1.234", "1500"], ",", ".", ",", "."],
      [["1'234.50", "5.00"], ".", "'", ".", "'"],
      // it cannot
      [["12.5", "1234.75"], ",", ".", ".", ""],
      [["1,234.56", "-5.00"], ",", ".", ".", ","],
      [["12.5", "1234.75"], ".", ".", ".", ""],
    ] as const)(
      "already chosen stays when every value can have it: %j with %s and %s",
      (amounts, decimal, thousands, toDecimal, toThousands) => {
        const g = guessProfile(table([...amounts]), { decimalSeparator: decimal, thousandsSeparator: thousands });
        expect(g).toMatchObject({ columns: { amount: "Summa" }, decimalSeparator: toDecimal, thousandsSeparator: toThousands });
      },
    );

    it("is looked for in every row, not only the first ones", () => {
      expect(guess(...new Array<string>(300).fill("-5,00"), "1.234").thousandsSeparator).toBe(".");
    });
  });

  it("makes a file name pattern", () => {
    expect(patternFromFileName("s-pankki_2024_01-2024_12.csv")).toBe("s-pankki");
    expect(patternFromFileName("osingot-2023-2024.csv")).toBe("osingot");
    expect(patternFromFileName("tulot.csv")).toBe("tulot");
    expect(patternFromFileName("2024.csv")).toBe("2024");
  });
});

describe("rule drafts", () => {
  it("matches the row it was made from", () => {
    const row = { account: "s-pankki", description: "K-Market (Kamppi)", info: "", amount: -3.2 };
    const rule = { ...ruleFromRow(row, "26"), class: "menot" };
    expect(rule).toMatchObject({ id: "26", description: "K-Market \\(Kamppi\\)", amount: "neg" });
    expect(categorizeRow(compileRules([rule]), row)?.ruleId).toBe("26");
    expect(escapeRegex("a.b*c")).toBe("a\\.b\\*c");
  });

  it("takes the amount match of a group from its rows: one sign, else any", () => {
    expect(amountMatchOf([-3, -4])).toBe("neg");
    expect(amountMatchOf([3, 4])).toBe("pos");
    // a purchase and its refund: total 0, but the rule must still hit both rows
    expect(amountMatchOf([5, -5])).toBe("any");
    // mixed signs with a non-zero total
    expect(amountMatchOf([-10, -10, 4])).toBe("any");
    expect(amountMatchOf([null])).toBe("any");
    const rows = [
      { account: "a", description: "Shop", info: "", amount: 5 },
      { account: "a", description: "Shop", info: "", amount: -5 },
    ];
    const rule = { ...ruleFromRow({ ...rows[0]!, amountMatch: amountMatchOf(rows.map((r) => r.amount)) }, "1"), class: "menot" };
    expect(rows.map((r) => categorizeRow(compileRules([rule]), r)?.ruleId)).toEqual(["1", "1"]);
  });

  it("carries the info (lisätieto) of the row into the draft", () => {
    const row = { account: "s-pankki", description: "Korttiosto", info: "Example Oy 1234567-8", amount: -9 };
    expect(ruleFromRow(row, "1")).toMatchObject({ description: "Korttiosto", info: "Example Oy 1234567-8" });
  });

  it("matches on info alone: only rows with that info, whatever the description", () => {
    const rule = {
      id: "7",
      account: "",
      description: "",
      info: "example oy",
      amount: "any" as const,
      class: "menot",
      category: "Food",
      subCategory: "",
    };
    const compiled = compileRules([rule]);
    const row = (info: string) => ({ account: "a", description: "Korttiosto", info, amount: -5 });
    expect(categorizeRow(compiled, row("EXAMPLE OY 1234567-8"))?.ruleId).toBe("7");
    expect(categorizeRow(compiled, row("Other Ab"))).toBeNull();
  });
});

describe("duplicate groups", () => {
  const row = (txId: string, hash: string, description = "Prisma", sourceFile = "old.csv"): SourceRow => ({
    txId,
    contentHash: hash,
    occurrence: 1,
    sourceFile,
    columns: {},
    fields: { date: "2024-01-01", account: "a", description, info: "", amount: -5 },
  });

  it("groups rows with the same key but different hashes and files until decided", () => {
    const rows = [row("a-1", "a"), row("b-1", "b", "Prisma", "new.csv"), row("a-2", "a"), row("c-1", "c", "Lidl")];
    expect(findDuplicateGroups(rows).map((g) => g.map((r) => r.txId))).toEqual([["a-1", "b-1", "a-2"]]);
    const decided = new Set([decisionKey("a-1", "b-1"), decisionKey("a-2", "b-1")]);
    expect(findDuplicateGroups(rows, decided)).toEqual([]);
  });

  it("does not group rows of one file: two rows that differ in a file are two events", () => {
    expect(findDuplicateGroups([row("a-1", "a"), row("b-1", "b")])).toEqual([]);
    // a third row from another file opens the group; the pair inside the old file needs no decision
    const rows = [row("a-1", "a"), row("b-1", "b"), row("e-1", "e", "Prisma", "new.csv")];
    expect(findDuplicateGroups(rows)).toHaveLength(1);
    expect(findDuplicateGroups(rows, new Set([decisionKey("a-1", "e-1"), decisionKey("b-1", "e-1")]))).toEqual([]);
  });
});

describe("dates that read both as day-month and as month-day", () => {
  it("are named by their first value when no day is over 12", () => {
    expect(readsBothWays(["03/04/2026", "", "12/05/2026"], "%d/%m/%Y")).toBe("03/04/2026");
    expect(readsBothWays(["03/04/2026"], "%m/%d/%Y")).toBe("03/04/2026");
  });

  it("are named although one value is no date, by the first date that the two ways read differently", () => {
    expect(readsBothWays(["05/05/2026", "03/04/2026", "Total"], "%d/%m/%Y")).toBe("03/04/2026");
  });

  it("are not named when every date reads the same both ways", () => {
    expect(readsBothWays(["05/05/2026", "04/04/2026"], "%d/%m/%Y")).toBeNull();
  });

  it("are not named when one row has a day over 12, or the format has no month-first twin", () => {
    expect(readsBothWays(["03/04/2026", "13/05/2026"], "%d/%m/%Y")).toBeNull();
    expect(readsBothWays(["3.4.2026"], "%d.%m.%Y")).toBeNull();
    expect(readsBothWays(["2026-04-03"], "%Y-%m-%d")).toBeNull();
    expect(readsBothWays([], "%d/%m/%Y")).toBeNull();
  });
});

describe("a rule with a letter that a file writes as two characters", () => {
  const rule = {
    ...ruleFromRow({ account: "bank", description: "K\u00e4ytt\u00f6", info: "", amount: -1 }, "1"),
    class: "menot",
    account: "",
  };
  const hit = (description: string, r = rule) =>
    categorizeRow(compileRules([r]), { account: "bank", description, info: "", amount: -1 })?.ruleId;

  it("matches the file made on a Mac (a and a mark) as the one made on Windows", () => {
    expect(hit("K\u00c4YTT\u00d6 OY")).toBe("1");
    expect(hit("KA\u0308YTTO\u0308 OY")).toBe("1");
  });

  it("matches the other way round, and as a pattern", () => {
    expect(hit("K\u00e4ytt\u00f6 Oy", { ...rule, description: "Ka\u0308ytto\u0308" })).toBe("1");
    expect(hit("Ka\u0308ytto\u0308 Oy", { ...rule, description: "^k\u00e4ytt\u00f6" })).toBe("1");
  });
});
