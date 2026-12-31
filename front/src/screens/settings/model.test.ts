// The settings draft: number typing, next ids, and the checks that block saving.
import type { SqlJsStatic } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { saveDraft } from "../../project/service";
import { Project } from "../../storage/project";
import { loadSqlJs } from "../../storage/sqljs";
import { fmt } from "../../ui/texts";
import { moveRule, nextNumericId, parseNumber, rebaseDraft, rebaseFixes, toSettings, validate, type Draft } from "./model";

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await loadSqlJs();
});

const draft = (patch: Partial<Draft> = {}): Draft => ({
  revision: 0,
  rules: [],
  splits: [],
  fixes: [],
  targets: [],
  defaultOwner: "a",
  accountOwners: {},
  ...patch,
});

describe("corrections stored after the draft was loaded", () => {
  const fix = (id: string, txId: string, category: string) => ({ id, txId, category });
  const base = [fix("1", "a", "x"), fix("2", "b", "x"), fix("3", "c", "x")];

  it("are kept, with what the user added, edited and removed", () => {
    const mine = [fix("1", "a", "edited"), fix("3", "c", "x"), fix("4", "d", "added")];
    const stored = [fix("1", "a", "x"), fix("2", "b", "x"), fix("3", "c", "elsewhere"), fix("5", "e", "elsewhere")];
    expect(rebaseFixes(mine, base, stored)).toEqual([
      fix("1", "a", "edited"),
      fix("3", "c", "elsewhere"),
      fix("5", "e", "elsewhere"),
      fix("4", "d", "added"),
    ]);
    expect(rebaseFixes(base, base, [])).toEqual([]);
  });

  it("keep their number when a new or edited correction of the draft has the same one", () => {
    const stored = [fix("1", "a", "x"), fix("2", "b", "x"), fix("3", "other", "x"), fix("4", "e", "x")];
    const mine = [...base.slice(0, 2), fix("3", "c", "edited"), fix("4", "d", "added")];
    expect(rebaseFixes(mine, base, stored)).toEqual([...stored, fix("5", "c", "edited"), fix("6", "d", "added")]);
  });
});

describe("account owners stored after the draft was loaded", () => {
  it("are kept, with the owners the user changed and the accounts the user removed", () => {
    const base = draft({ accountOwners: { "Yhteinen tili": "Aino", Kortti: "Aino", Vanha: "Aino" } });
    const mine = draft({ accountOwners: { "Yhteinen tili": "Eero", Kortti: "Aino" } });
    const stored = draft({ accountOwners: { "Yhteinen tili": "Aino", Kortti: "Eero", Vanha: "Aino", Osingot: "Aino" } });
    expect(rebaseDraft(mine, base, stored).accountOwners).toEqual({ "Yhteinen tili": "Eero", Kortti: "Eero", Osingot: "Aino" });
  });
});

describe("settings draft", () => {
  it("reads numbers as typed in Finnish or English", () => {
    expect(parseNumber("1 234,5")).toBe(1234.5);
    expect(parseNumber("−5")).toBe(-5);
    expect(parseNumber("")).toBeNaN();
  });

  it("gives the next free numeric id, ignoring other ids", () => {
    expect(nextNumericId(["1", "7", "k-x"])).toBe("8");
    expect(nextNumericId([])).toBe("1");
  });

  it("blocks saving a split with a wrong date or share", () => {
    const p = Project.create(SQL);
    p.setSettings({ defaultOwner: "a" });
    const split = { start: "2024-01-01", end: "2024-12-31", account: "pankki", share: 0.5, owner: "a" };
    expect(validate(p, draft({ splits: [split] }))).toBe("");
    expect(validate(p, draft({ splits: [{ ...split, start: "1.1.2024" }] }))).not.toBe("");
    expect(validate(p, draft({ splits: [{ ...split, end: "2024-02-31" }] }))).toBe(fmt("invalidDate", { v: "2024-02-31" }));
    expect(validate(p, draft({ splits: [{ ...split, share: 1.5 }] }))).not.toBe("");
  });

  it("lets every other save through while stored items have a date that does not exist", () => {
    const p = Project.create(SQL);
    p.setSettings({ defaultOwner: "a" });
    const target = {
      name: "x",
      start: "2024-01-01",
      end: "2024-02-31",
      owner: "a",
      monthlyAmount: 1,
      class: "menot",
      category: "",
      subCategory: "",
    };
    const split = { start: "2024-01-01", end: "2024-02-31", account: "pankki", share: 0.5, owner: "a" };
    const fix = { id: "1", txId: "gone-1", date: "2024-02-31" };
    const other = { ...target, name: "y" };
    const stored = { targets: [target, other], splits: [split], fixes: [fix] };
    saveDraft(p, stored);
    const save = (patch: Partial<Draft>) => {
      const d = draft({ ...stored, ...patch });
      expect(validate(p, d)).toBe("");
      saveDraft(p, toSettings(d));
    };
    const rule = {
      id: "1",
      account: "",
      description: "kauppa",
      info: "",
      amount: "any" as const,
      class: "menot",
      category: "",
      subCategory: "",
    };
    save({ rules: [rule] });
    expect(p.getRules()).toEqual([rule]);
    const repaired = { ...target, end: "2024-02-29" };
    save({ targets: [repaired, other] });
    expect(p.getTargets()).toEqual([repaired, other]);
    save({ targets: [other] });
    expect(p.getTargets()).toEqual([other]);
    // the item itself is asked once it changes
    const wrong = fmt("invalidDate", { v: "2024-02-31" });
    expect(validate(p, draft({ targets: [{ ...other, name: "z" }] }))).toBe(wrong);
    expect(validate(p, draft({ splits: [{ ...split, share: 1 }] }))).toBe(wrong);
    expect(validate(p, draft({ fixes: [{ ...fix, category: "z" }] }))).toBe(wrong);
  });

  it("blocks a rule without a condition (it would take every row), but an amount alone is a condition", () => {
    const p = Project.create(SQL);
    p.setSettings({ defaultOwner: "a" });
    const rule = { id: "1", account: "", description: "", info: "", amount: "any" as const, class: "menot", category: "", subCategory: "" };
    expect(validate(p, draft({ rules: [rule] }))).toContain("1");
    expect(validate(p, draft({ rules: [{ ...rule, description: "prisma" }] }))).toBe("");
    // v2's rule 0: every zero-sum row out
    expect(validate(p, draft({ rules: [{ ...rule, amount: "zero", class: "pois" }] }))).toBe("");
    // ".*" matches everything too
    expect(validate(p, draft({ rules: [{ ...rule, description: ".*" }] }))).toContain("1");
    // a rule saved like that before is not blocked again: only new or changed rules are asked
    p.setRules([rule]);
    expect(validate(p, draft({ rules: [rule] }))).toBe("");
    expect(validate(p, draft({ rules: [{ ...rule, class: "tulot" }] }))).toContain("1");
  });

  it("blocks a new pattern that could block the page, and leaves a stored one as it is", () => {
    const p = Project.create(SQL);
    p.setSettings({ defaultOwner: "a" });
    const rule = { id: "1", account: "", description: "", info: "", amount: "any" as const, class: "menot", category: "", subCategory: "" };
    const check = (description: string) => validate(p, draft({ rules: [{ ...rule, description }] }));
    for (const slow of ["(a+)+$", "(?:a*)*$", "([a-z]+)*$", "(\\w+\\s?)+oy", "(a+|b)+$", "(b|a+)+$", "(a{2,})+$", "(a+){2,}$", "(a+?)+$"])
      expect(check(slow)).toBe(fmt("slowPattern", { e: slow }));
    for (const fine of ["^(\\w+\\s)+oy$", "^(\\d+,)*\\d+$", "^(\\d{4})+$", "^(k-.*)?market", "^\\(a+\\)+$", "EUR (Dist"])
      expect(check(fine)).toBe("");
    const stored = { ...rule, description: "(\\w+\\s?)+oy" };
    p.setRules([stored]);
    expect(validate(p, draft({ rules: [stored] }))).toBe("");
    expect(validate(p, draft({ rules: [{ ...stored, category: "ruoka" }] }))).toBe("");
    expect(validate(p, draft({ rules: [{ ...stored, info: "(a+)+" }] }))).toBe(fmt("slowPattern", { e: "(a+)+" }));
  });

  it("moves a rule to the start, to the end, or right after another rule", () => {
    const ids = (rs: { id: string }[]) => rs.map((r) => r.id).join("");
    const mk = () =>
      ["a", "b", "c", "d"].map((id) => ({
        id,
        account: "",
        description: id,
        info: "",
        amount: "any" as const,
        class: "menot",
        category: "",
        subCategory: "",
      }));
    let rs = mk();
    expect(moveRule(rs, 2, "start")).toBe(0);
    expect(ids(rs)).toBe("cabd");
    rs = mk();
    expect(moveRule(rs, 0, "end")).toBe(3);
    expect(ids(rs)).toBe("bcda");
    // after a rule below it, and after a rule above it
    rs = mk();
    expect(moveRule(rs, 0, { after: "c" })).toBe(2);
    expect(ids(rs)).toBe("bcad");
    rs = mk();
    expect(moveRule(rs, 3, { after: "a" })).toBe(1);
    expect(ids(rs)).toBe("adbc");
    rs = mk();
    expect(moveRule(rs, 1, { after: "x" })).toBe(-1);
    expect(ids(rs)).toBe("abcd");
  });
});
