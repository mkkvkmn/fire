// The file profile editor's column roles, profile list, save order and date examples (no DOM).
import type { SqlJsStatic } from "sql.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import type { Project } from "../../storage/project";
import { fmt, plural, setLang, t } from "../../ui/texts";
import { MAX_FILE_BYTES } from "../../engine/limits";
import { parseAmount } from "../../engine/amounts";
import { PRESETS } from "../../engine/presets";
import { defaultProfile } from "../../engine/profiles";
import type { SourceProfile } from "../../engine/types";
import { checkProfileMove, importFile, moveProfileFiles, rebuildLedger, updateProfile } from "../../project/service";
import { Staging } from "../../project/staging";
import { Project as ProjectFile } from "../../storage/project";
import { loadSqlJs } from "../../storage/sqljs";
import { countOpenFiles, dateExample, fileProblemText, ProfileEditor } from "./profileEditor";

/** A made-up file with the columns of the ready-made "nordea" template. */
const NORDEA_FILE = new TextEncoder().encode("Kirjauspäivä;Määrä;Otsikko;Maksaja\r\n2026/02/01;-1,00;Kauppa;A\r\n");
const FILE = new TextEncoder().encode("Päivä;Summa;Saaja;Viesti;Tili\r\n1.2.2024;-12,50;Prisma;KORTTIOSTO;FI00\r\n");
/** Only what the editor reads from a project. */
const project = { getProfiles: () => [] } as unknown as Project;

describe("profile editor", () => {
  it("writes a date format as the last day of 2026", () => {
    expect(dateExample("%d.%m.%Y")).toBe("31.12.2026");
    expect(dateExample("%Y-%m-%d")).toBe("2026-12-31");
    expect(dateExample("%Y-%m-%d %H:%M:%S.%f|%Y-%m-%d %H:%M:%S")).toBe("2026-12-31 14:05:09.000 / 2026-12-31 14:05:09");
  });

  it("gives each column one role, moving a single role and keeping several descriptions in file order", () => {
    const ed = new ProfileEditor(project, "bank.csv", FILE, "");
    ed.setRole("Päivä", "date");
    ed.setRole("Viesti", "description");
    ed.setRole("Saaja", "description");
    expect(ed.draft.columns.description).toEqual(["Saaja", "Viesti"]);
    // the amount moves from one column to another; the old one is no longer used
    ed.setRole("Summa", "amount");
    ed.setRole("Tili", "amount");
    expect(ed.draft.columns.amount).toBe("Tili");
    expect(ed.roleOf("Summa")).toBe("");
    // a column changes role: it leaves the old one
    ed.setRole("Viesti", "info");
    expect(ed.draft.columns.description).toEqual(["Saaja"]);
    expect(ed.draft.columns.info).toEqual(["Viesti"]);
    // the account column, and back to one account for every row
    ed.setRole("Tili", "account");
    expect(ed.draft.accountColumn).toBe("Tili");
    expect(ed.draft.columns.amount).toBe("");
    ed.setRole("Tili", "");
    expect(ed.draft.accountColumn).toBeUndefined();
  });

  describe("the file profile list", () => {
    const saved: SourceProfile = {
      ...structuredClone(PRESETS[0]!),
      id: "p-saved",
      name: "old-bank.v1",
      filePattern: "old-bank",
      account: "Old account",
    };
    const withSaved = {
      getProfiles: () => [saved],
      getSplits: () => [],
      getSettings: () => ({ accountOwners: {} }),
    } as unknown as Project;
    const selected = (ed: ProfileEditor) =>
      [
        ...(/<select data-pf="use"[^>]*>([\s\S]*?)<\/select>/.exec(ed.render("Me", ""))?.[1] ?? "").matchAll(/value="([^"]*)" selected/g),
      ].map((m) => m[1]);

    it("keeps a picked profile selected and applies it, also when its columns are not in the file", () => {
      const ed = new ProfileEditor(withSaved, "bank.csv", FILE, "");
      // a new profile: no list of saved profiles
      expect(ed.mode).toBe("new");
      expect(ed.render("Me", "")).not.toContain('data-pf="use"');
      ed.setMode("saved");
      expect(selected(ed)).toEqual(["p-saved"]);
      expect(ed.draft).toEqual(saved);
      expect(ed.problem()).toContain("Kirjauspäivä");
      ed.guess();
      expect(selected(ed)).toEqual(["p-saved"]);
      ed.setMode("new");
      expect(ed.mode).toBe("new");
      expect(ed.draft.id).not.toBe("p-saved");
    });

    it("lists only saved profiles, and a saved one has no name or pattern field to fill", () => {
      const ed = new ProfileEditor(withSaved, "old-bank_2.csv", FILE, "p-saved");
      const page = ed.render("Me", "");
      expect(ed.mode).toBe("saved");
      expect(page).not.toContain('data-pf="name"');
      expect(page).not.toContain('data-pf="filePattern"');
      for (const preset of PRESETS) expect(page).not.toContain(preset.id);
      expect(page).toContain(saved.filePattern);
    });

    it("offers no choice between new and saved when the project has no profile", () => {
      const none = { ...withSaved, getProfiles: () => [] } as unknown as Project;
      const page = new ProfileEditor(none, "bank.csv", FILE, "").render("Me", "");
      expect(page).not.toContain('data-imp="profileMode"');
      expect(page).toContain(t("startFromGuess"));
      expect(page).not.toContain('data-pf="start"');
    });

    it("starts a new profile from the template whose columns the file has, whatever the file is called", () => {
      const ed = new ProfileEditor(withSaved, "tapahtumat_2026.csv", NORDEA_FILE, "");
      expect(ed.templates.map((x) => x.id)).toEqual(["preset-nordea"]);
      expect(ed.draft.columns.date).toBe("Kirjauspäivä");
      // the name and the pattern are the file's, not the template's
      expect([ed.draft.name, ed.draft.filePattern, ed.draft.account]).toEqual(["tapahtumat", "tapahtumat", "tapahtumat"]);
      expect(ed.recognises()).toBe(true);
      const page = ed.render("Me", "");
      expect(page).toMatch(/value="preset-nordea" selected/);
      expect(page).toContain(t("startFromTemplate"));
      // "Arvaa tiedostosta" in the same list starts from a guess
      ed.use("");
      expect(ed.render("Me", "")).toContain(t("startFromGuess"));
      expect(ed.render("Me", "")).toMatch(/<option value="" selected/);
    });

    it("offers no template to a file that has none's columns: a preprocessor's own columns do not count", () => {
      const ed = new ProfileEditor(withSaved, "nordea.csv", FILE, "");
      expect(ed.templates).toEqual([]);
      expect(ed.draft.name).toBe("nordea");
    });

    it("says whether the file name pattern recognises the open file", () => {
      const ed = new ProfileEditor(withSaved, "bank.csv", FILE, "");
      expect(ed.patternNote()).toBe(t("patternHint"));
      ed.setField("filePattern", "other");
      expect(ed.patternNote()).toBe(t("patternMisses"));
    });

    it("never saves a ready-made or new profile over the saved one picked before it", () => {
      for (const opened of ["", "p-saved"]) {
        const ed = new ProfileEditor(withSaved, "bank.csv", FILE, opened);
        ed.use("p-saved");
        ed.use(PRESETS[1]!.id);
        expect(ed.draft.id).not.toBe("p-saved");
        ed.use("p-saved");
        ed.use("");
        expect(ed.draft.id).not.toBe("p-saved");
      }
    });
  });

  describe("saving beside the other saved profiles", () => {
    let SQL: SqlJsStatic;
    beforeAll(async () => {
      SQL = await loadSqlJs();
      setLang("en");
    });
    afterAll(() => setLang("fi"));

    const bank = defaultProfile({
      id: "bank",
      name: "bank",
      filePattern: "bank",
      delimiter: ";",
      account: "Bank",
      columns: { date: "Päivä", amount: "Summa", description: ["Saaja"], info: [] },
    });
    const card = { ...bank, id: "card", name: "card", filePattern: "card", account: "Card" };
    const make = () => {
      const p = ProjectFile.create(SQL);
      p.setSettings({ defaultOwner: "a" });
      p.setProfiles([bank, card]);
      return p;
    };
    /** A new profile for a file, with the columns chosen. */
    const newFor = (p: ProjectFile, name: string) => {
      const ed = new ProfileEditor(p, name, FILE, "");
      ed.setRole("Päivä", "date");
      ed.setRole("Summa", "amount");
      ed.setRole("Saaja", "description");
      return ed;
    };
    /** What Save does in the import. */
    const save = (p: ProjectFile, ed: ProfileEditor) => {
      const staging = new Staging();
      staging.add(p, [{ name: ed.fileName, bytes: FILE }]);
      staging.useProfile(p, staging.files[0]!.key, ed.draft);
    };
    const order = (p: ProjectFile) => p.getProfiles().map((x) => x.name);
    const nextGets = (p: ProjectFile, name: string) => {
      const staging = new Staging();
      staging.add(p, [{ name, bytes: FILE }]);
      return p.getProfiles().find((x) => x.id === staging.files[0]!.profileId)?.name;
    };

    it("edits only the opened profile in the stored profile's editor, which has no profile list", () => {
      const p = make();
      importFile(p, "bank.csv", FILE, bank);
      const ed = new ProfileEditor(p, "bank.csv", FILE, "bank", true);
      expect(ed.render("a", "")).not.toContain('data-pf="use"');
      expect(ed.render("a", "")).toContain('data-pf="name"');
      ed.setField("accountName", "Other");
      expect(ed.problem()).toBe("");
      updateProfile(p, ed.draft);
      expect(p.getProfiles()).toEqual([{ ...bank, account: "Other" }, card]);
    });

    it("edits the name, pattern and account of a stored profile that has no imported file", () => {
      const p = make();
      const ed = new ProfileEditor(p, "", new Uint8Array(), "card", true);
      const page = ed.render("a", "");
      expect(page).toContain('data-pf="name" value="card"');
      expect(page).toContain('data-pf="filePattern" value="card"');
      expect(page).toContain('data-pf="accountName" value="Card"');
      expect(page).not.toContain("data-preview");
      // Save is on with no file to read; the name and pattern rules still hold
      expect(ed.problem()).toBe("");
      ed.setField("name", "bank");
      expect(ed.fieldProblem()?.field).toBe("name");
      ed.setField("name", "credit card");
      ed.setField("filePattern", "cc");
      expect(ed.fieldProblem()).toBeNull();
      updateProfile(p, ed.draft);
      expect(p.getProfiles()[1]).toEqual({ ...card, name: "credit card", filePattern: "cc" });
    });

    it("puts a new profile ahead of the saved ones that recognise the file, and says so first", () => {
      const p = make();
      const ed = newFor(p, "bank-march.csv");
      ed.setField("name", "march");
      expect(ed.replaceNote()).toBe(fmt("profileReplaces", { name: "bank" }));
      expect(ed.problem()).toBe("");
      expect(ed.fieldProblem()).toBeNull();
      save(p, ed);
      expect(order(p)).toEqual(["march", "bank", "card"]);
      expect(nextGets(p, "bank-march.csv")).toBe("march");
    });

    it("keeps the order for a new profile whose pattern does not match the file", () => {
      const p = make();
      const ed = newFor(p, "bank-march.csv");
      ed.setField("name", "march");
      ed.setField("filePattern", "other");
      expect(ed.replaceNote()).toBe("");
      save(p, ed);
      expect(order(p)).toEqual(["bank", "card", "march"]);
    });

    it("moves a picked profile ahead only when its own pattern matches the file", () => {
      const p = make();
      const wide = { ...card, id: "wide", name: "wide", filePattern: "ba" };
      p.setProfiles([card, bank, wide]);
      const ed = newFor(p, "bank.csv");
      ed.use("card");
      expect(ed.replaceNote()).toBe("");
      save(p, ed);
      expect(order(p)).toEqual(["card", "bank", "wide"]);
      ed.use("wide");
      save(p, ed);
      expect(order(p)).toEqual(["card", "wide", "bank"]);
      expect(nextGets(p, "bank.csv")).toBe("wide");
    });

    it("adds the file's name to a picked saved profile that does not recognise it, and Save keeps it", () => {
      const p = make();
      const ed = newFor(p, "other_2026.csv");
      ed.use("card");
      expect(ed.recognises()).toBe(false);
      expect(ed.render("a", "")).toContain('data-imp="addPattern"');
      ed.addPattern();
      expect(ed.recognises()).toBe(true);
      expect(ed.render("a", "")).not.toContain('data-imp="addPattern"');
      expect(ed.fieldProblem()).toBeNull();
      save(p, ed);
      expect(p.getProfiles().map((x) => [x.name, x.filePattern])).toEqual([
        ["bank", "bank"],
        ["card", "card|other"],
      ]);
      // the old name and the new one both get the profile
      expect(nextGets(p, "other_2027.csv")).toBe("card");
      expect(nextGets(p, "card.csv")).toBe("card");
    });

    it("gives a new profile the first name no saved one has, from a guess or from a template", () => {
      const p = make();
      p.setProfiles([bank, { ...card, name: "bank 2" }]);
      const ed = new ProfileEditor(p, "bank.csv", FILE, "");
      expect(ed.draft.name).toBe("bank 3");
      expect(ed.draft.filePattern).toBe("bank");
      expect(ed.fieldProblem()).toBeNull();
      const fromTemplate = new ProfileEditor(p, "bank.csv", NORDEA_FILE, "");
      expect(fromTemplate.templates).toHaveLength(1);
      expect(fromTemplate.draft.name).toBe("bank 3");
    });

    it("gives a saved profile to the other staged files that had none and match it", () => {
      const p = make();
      const staging = new Staging();
      staging.add(p, [
        { name: "shop_1.csv", bytes: FILE },
        { name: "shop_2.csv", bytes: FILE },
        { name: "till.csv", bytes: FILE },
        { name: "card.csv", bytes: FILE },
      ]);
      const ed = newFor(p, "shop_1.csv");
      staging.useProfile(p, staging.files[0]!.key, ed.draft);
      expect(staging.files.map((f) => f.profileId)).toEqual([ed.draft.id, ed.draft.id, "", "card"]);
    });

    it("puts a waiting file back to no profile when its profile is deleted, and gives it one that fits later", () => {
      const p = make();
      const staging = new Staging();
      staging.add(p, [{ name: "card.csv", bytes: FILE }]);
      expect(staging.files[0]!.rows).toHaveLength(1);
      p.setProfiles([bank]);
      staging.read(p);
      expect([staging.files[0]!.profileId, staging.files[0]!.recognised, staging.files[0]!.rows.length]).toEqual(["", false, 0]);
      p.setProfiles([bank, { ...card, id: "card-2" }]);
      staging.read(p);
      expect([staging.files[0]!.profileId, staging.files[0]!.recognised, staging.files[0]!.rows.length]).toEqual(["card-2", true, 1]);
    });

    it("moves a profile's imported files to a profile that reads them the same, and deletes the first", () => {
      const p = make();
      const twin = { ...bank, id: "twin", name: "bank 2", filePattern: "other" };
      p.setProfiles([bank, card, twin]);
      importFile(p, "bank.csv", FILE, bank);
      rebuildLedger(p);
      const before = p.getLedger();
      expect(before).toHaveLength(1);
      expect(checkProfileMove(p, "bank", "twin")).toEqual({ files: 1, rows: 1, differs: null });
      expect(moveProfileFiles(p, "bank", "twin")).toBe(true);
      expect(p.getProfiles().map((x) => x.id)).toEqual(["card", "twin"]);
      expect(p.getSourceFiles().map((f) => f.profileId)).toEqual(["twin"]);
      expect(p.getLedger()).toEqual(before);
    });

    it("refuses the move, and says what differs, when the target profile gives another row", () => {
      const p = make();
      importFile(p, "bank.csv", FILE, bank);
      rebuildLedger(p);
      const before = p.getLedger();
      // another account name
      expect(checkProfileMove(p, "bank", "card").differs).toEqual({ file: "bank.csv", field: "account", from: "Bank", to: "Card" });
      expect(moveProfileFiles(p, "bank", "card")).toBe(false);
      expect(p.getProfiles().map((x) => x.id)).toEqual(["bank", "card"]);
      expect(p.getSourceFiles().map((f) => f.profileId)).toEqual(["bank"]);
      expect(p.getLedger()).toEqual(before);
      // another sign
      p.setProfiles([bank, { ...bank, id: "flip", name: "flip", sign: { kind: "flip" } }]);
      expect(checkProfileMove(p, "bank", "flip").differs).toEqual({ file: "bank.csv", field: "amount", from: "-12.5", to: "12.5" });
      // a profile that does not read the file: another separator, or a column the file does not have
      p.setProfiles([bank, { ...bank, id: "comma", name: "comma", delimiter: "," }]);
      expect(checkProfileMove(p, "bank", "comma").differs).toEqual({ file: "bank.csv", field: "read", from: "", to: "" });
      p.setProfiles([bank, { ...bank, id: "x", name: "x", columns: { ...bank.columns, info: ["Missing"] } }]);
      expect(checkProfileMove(p, "bank", "x").differs?.field).toBe("read");
      // not to itself, and not to a profile that is not there
      expect(checkProfileMove(p, "bank", "bank").differs).not.toBeNull();
      expect(checkProfileMove(p, "bank", "gone").differs).not.toBeNull();
    });

    it("refuses at the field an empty name or pattern and a name another profile has", () => {
      const p = make();
      const ed = newFor(p, "other.csv");
      ed.setField("name", " card ");
      expect(ed.fieldProblem()).toEqual({ field: "name", text: fmt("profileNameTaken", { name: "card" }) });
      ed.setField("name", "");
      expect(ed.fieldProblem()).toEqual({ field: "name", text: t("needProfileName") });
      expect(ed.problem()).toBe("");
      ed.setField("name", "other");
      ed.setField("filePattern", "");
      expect(ed.fieldProblem()).toEqual({ field: "filePattern", text: t("needProfilePattern") });
      // a pattern that could block the page; a stored one is not asked again
      ed.setField("filePattern", "(a+)+$");
      expect(ed.fieldProblem()).toEqual({ field: "filePattern", text: fmt("slowPattern", { e: "(a+)+$" }) });
      p.setProfiles([{ ...bank, filePattern: "(\\w+-?)+" }, card]);
      expect(new ProfileEditor(p, "bank.csv", FILE, "bank", true).fieldProblem()).toBeNull();
      // Save stays enabled: pressing it shows the field
      expect(ed.problem()).toBe("");
      p.setProfiles([bank, { ...card, name: "bank" }]);
      expect(new ProfileEditor(p, "bank.csv", FILE, "bank", true).fieldProblem()).toBeNull();
    });

    it("opens a recognised file on its saved profile and an unrecognised one on a new profile", () => {
      const p = make();
      expect(new ProfileEditor(p, "bank.csv", FILE, "bank").mode).toBe("saved");
      const ed = new ProfileEditor(p, "other.csv", FILE, "");
      expect(ed.mode).toBe("new");
      // "Tallennettu profiili" takes the profile that knows the file's name, else the first
      ed.setMode("saved");
      expect(ed.choice).toBe("bank");
      const known = new ProfileEditor(p, "card_2.csv", FILE, "");
      known.setMode("saved");
      expect(known.choice).toBe("card");
    });
  });

  it("puts the reading settings back on Peruuta, keeps them on Käytä, and knows when something changed", () => {
    const ed = new ProfileEditor(project, "bank.csv", FILE, "");
    const before = { delimiter: ed.draft.delimiter, skipRows: ed.draft.skipRows, preprocessor: ed.draft.preprocessor };
    ed.openReading();
    expect(ed.readingChanged()).toBe(false);
    ed.setField("delimiter", ",");
    ed.setField("skipRows", "2");
    ed.setField("preprocessor", "x");
    expect(ed.readingChanged()).toBe(true);
    ed.cancelReading();
    expect(ed.readingOpen).toBe(false);
    expect({ delimiter: ed.draft.delimiter, skipRows: ed.draft.skipRows, preprocessor: ed.draft.preprocessor }).toEqual(before);
    ed.openReading();
    ed.setField("skipRows", "1");
    ed.applyReading();
    expect(ed.readingOpen).toBe(false);
    expect(ed.draft.skipRows).toBe(1);
  });

  it("says under the reading settings what they give: the file's size, or why it reads wrong", () => {
    const ed = new ProfileEditor(project, "bank.csv", FILE, "");
    expect(ed.readingResult()).toContain("5");
    ed.setField("delimiter", ",");
    ed.reload();
    // one column only: the separator is the likely cause
    expect(ed.readingResult()).toContain("bad-text");
  });

  describe("a guessed thousands separator", () => {
    // sheet A has amounts as text, sheet B as numbers
    const book = () => {
      const wb = XLSX.utils.book_new();
      const sheet = (...amounts: (string | number)[]) =>
        XLSX.utils.aoa_to_sheet([["Päivä", "Summa", "Saaja", "Kulu"], ...amounts.map((a) => ["1.2.2024", a, "Prisma", 12.5])]);
      XLSX.utils.book_append_sheet(wb, sheet("1.234,56", "-5,00"), "A");
      XLSX.utils.book_append_sheet(wb, sheet(12.5, 1234.75), "B");
      return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    };
    const open = () => new ProfileEditor(project, "bank.xlsx", book(), "");
    const pickSheet = (ed: ProfileEditor, sheet: string) => {
      ed.setField("sheet", sheet);
      ed.reload();
    };

    it("does not stay when another sheet is read, with or without a new guess", () => {
      const ed = open();
      expect(ed.draft).toMatchObject({ decimalSeparator: ",", thousandsSeparator: "." });
      pickSheet(ed, "B");
      expect(ed.draft.thousandsSeparator).toBe("");
      expect(parseAmount("12.5", ed.draft)).toBe(12.5);
      ed.guess();
      expect(ed.draft).toMatchObject({ decimalSeparator: ".", thousandsSeparator: "" });
      expect(ed.problem()).toBe("");
      pickSheet(ed, "A");
      ed.guess();
      expect(ed.draft).toMatchObject({ decimalSeparator: ",", thousandsSeparator: "." });
    });

    it("does not stay when another column is the amount", () => {
      const ed = open();
      ed.setRole("Kulu", "amount");
      expect(ed.draft.thousandsSeparator).toBe("");
      ed.setRole("Summa", "amount");
      expect(ed.draft.thousandsSeparator).toBe(".");
    });

    it("comes back when the reading settings are cancelled, and is still a guess", () => {
      const ed = open();
      ed.openReading();
      ed.setField("thousandsSeparator", "'");
      ed.cancelReading();
      expect(ed.draft.thousandsSeparator).toBe(".");
      pickSheet(ed, "B");
      expect(ed.draft.thousandsSeparator).toBe("");
    });

    it("is checked against the values also when it was saved with the profile", () => {
      const saved = { ...open().draft, id: "bank", name: "bank" };
      expect(saved.thousandsSeparator).toBe(".");
      const withSaved = { getProfiles: () => [saved] } as unknown as Project;
      const ed = new ProfileEditor(withSaved, "bank.xlsx", book(), "bank");
      ed.setRole("Saaja", "info");
      ed.setRole("Saaja", "description");
      expect(ed.draft.thousandsSeparator).toBe(".");
      pickSheet(ed, "B");
      expect(parseAmount("12.5", ed.draft)).toBe(12.5);
      expect(ed.problem()).toBe("");
      // the saved profile itself is not touched
      expect(saved.thousandsSeparator).toBe(".");
    });

    describe("saved with the profile", () => {
      const withAmounts = (...amounts: string[]) => {
        const rows = amounts.map((a) => `1.2.2024;${a};Prisma;KORTTIOSTO;${a}`);
        const saved = defaultProfile({
          id: "bank",
          name: "bank",
          filePattern: "bank",
          delimiter: ";",
          thousandsSeparator: ".",
          columns: { date: "Päivä", amount: "Summa", description: ["Saaja"], info: [] },
        });
        const file = new TextEncoder().encode(["Päivä;Summa;Saaja;Viesti;Kulu", ...rows].join("\n"));
        return new ProfileEditor({ getProfiles: () => [saved] } as unknown as Project, "bank.csv", file, "bank");
      };

      it.each([[["1.234", "2.500", ",50"]], [["1.234,56", ",50"]], [["1.234", "007,00"]]])("stays with %j", (amounts) => {
        const ed = withAmounts(...amounts);
        ed.setRole("Viesti", "info");
        expect(ed.draft.thousandsSeparator).toBe(".");
        ed.setRole("Kulu", "amount");
        expect(ed.draft.thousandsSeparator).toBe(".");
        ed.reload();
        ed.guess();
        expect(ed.draft).toMatchObject({ decimalSeparator: ",", thousandsSeparator: "." });
      });

      it("goes with 12.5 when the amounts are read again, and not when an info column is chosen", () => {
        const ed = withAmounts("1.234", "12.5");
        ed.setRole("Viesti", "info");
        expect(ed.draft.thousandsSeparator).toBe(".");
        ed.setRole("Kulu", "amount");
        expect(ed.draft.thousandsSeparator).toBe("");
      });
    });

    it("comes from the debit and credit columns when the amounts are there", () => {
      const file = new TextEncoder().encode(
        "Päivä;Summa;Saaja;Otto;Pano\n1.2.2024;1.234,56;Prisma;12.5;\n2.2.2024;-5,00;Palkka;;1234.75\n",
      );
      const ed = new ProfileEditor(project, "bank.csv", file, "");
      expect(ed.draft.thousandsSeparator).toBe(".");
      ed.setField("sign", "debitCredit");
      ed.setRole("Otto", "debit");
      ed.setRole("Pano", "credit");
      ed.guess();
      expect(ed.draft).toMatchObject({ decimalSeparator: ".", thousandsSeparator: "" });
      expect(parseAmount("12.5", ed.draft)).toBe(12.5);
    });

    it("gives way to a chosen one, which stays while the values allow it", () => {
      const file = new TextEncoder().encode("Päivä;Summa;Saaja;Kulu\n1.2.2024;1.234;Prisma;12.5\n2.2.2024;5.678;Lidl;1234.75\n");
      const ed = new ProfileEditor(project, "bank.csv", file, "");
      expect(ed.draft.thousandsSeparator).toBe("");
      ed.setField("decimalSeparator", ",");
      ed.setField("thousandsSeparator", ".");
      ed.setField("encoding", "utf-8");
      ed.reload();
      ed.guess();
      expect(ed.draft).toMatchObject({ decimalSeparator: ",", thousandsSeparator: "." });
      ed.setRole("Kulu", "amount");
      expect(ed.draft.thousandsSeparator).toBe("");
      // "no separator" chosen by hand stays too
      const none = open();
      none.setField("thousandsSeparator", "");
      none.reload();
      expect(none.draft.thousandsSeparator).toBe("");
    });

    it("is never the decimal separator", () => {
      const ed = open();
      expect(ed.problem()).toBe("");
      ed.setField("decimalSeparator", ".");
      expect(ed.problem()).toBe(t("rowsUnreadHint"));
    });
  });

  it("will not save a profile that names a column the file does not have", () => {
    const ed = new ProfileEditor(project, "bank.csv", FILE, "");
    ed.draft.name = "Pankki";
    ed.setRole("Päivä", "date");
    ed.setRole("Saaja", "description");
    ed.setRole("Summa", "amount");
    expect(ed.problem()).toBe("");
    // another bank's file: its header is "Kirjauspäivä", not "Päivä"
    ed.draft.columns.date = "Kirjauspäivä";
    expect(ed.problem()).toContain("Kirjauspäivä");
  });

  it("takes columns the file does not have out of the profile, and keeps the ones it has", () => {
    const ed = new ProfileEditor(project, "bank.csv", FILE, "");
    ed.draft.name = "Pankki";
    ed.draft.columns = { date: "Päivä", amount: "Summa", description: ["Vanha", "Saaja"], info: ["Toinen"] };
    ed.draft.accountColumn = "Tilinro";
    expect(ed.problem()).toContain("Vanha");
    ed.dropMissing();
    expect(ed.draft.columns).toEqual({ date: "Päivä", amount: "Summa", description: ["Saaja"], info: [] });
    expect(ed.draft.accountColumn).toBeUndefined();
    expect(ed.problem()).toBe("");
  });

  it("counts a row with a bad date and a bad amount once in the preview", () => {
    const bad = new TextEncoder().encode("Päivä;Summa;Saaja\r\nx;y;Prisma\r\n1.2.2024;-1,00;Lidl\r\n");
    const p = { getProfiles: () => [], getSplits: () => [], getSettings: () => ({ accountOwners: {} }) } as unknown as Project;
    const ed = new ProfileEditor(p, "bank.csv", bad, "");
    ed.setRole("Päivä", "date");
    ed.setRole("Summa", "amount");
    ed.setRole("Saaja", "description");
    expect(ed.previewCard("a")).toContain(fmt("previewProblems", { e: 1 }));
  });

  it("does not count a date format typed by hand earlier as a change", () => {
    const ed = new ProfileEditor(project, "bank.csv", FILE, "");
    ed.openReading();
    ed.setField("dateFormatPick", "custom");
    expect(ed.readingChanged()).toBe(true);
    ed.setField("dateFormats", "%d/%m/%Y");
    ed.applyReading();
    ed.openReading();
    expect(ed.readingChanged()).toBe(false);
    ed.cancelReading();
    expect(ed.draft.dateFormats).toBe("%d/%m/%Y");
  });

  it("shows the row-limit warning in the preview of a cut file, and none for an uncut one", () => {
    const ed = new ProfileEditor(project, "bank.csv", FILE, "");
    const card = (): string => ed["mapCard"]();
    expect(card()).not.toContain("warn-text");
    expect(card()).not.toContain(fmt("rowLimitCut", { kept: "1", dropped: "2" }));
    ed["table"]!.cut = { kept: 1, dropped: 2 };
    expect(card()).toContain(`<div class="small warn-text">`);
    expect(card()).toContain(fmt("rowLimitCut", { kept: "1", dropped: "2" }));
  });

  it("says the dropped count is an upper bound", () => {
    expect(fmt("rowLimitCut", { kept: "1", dropped: "2" })).toContain("enintään 2");
  });

  describe("in English", () => {
    beforeAll(() => setLang("en"));
    afterAll(() => setLang("fi"));

    it("says the dropped count is an upper bound", () => {
      expect(fmt("rowLimitCut", { kept: "1", dropped: "2" })).toContain("up to 2");
    });
  });

  it("says what to do with a file that is too large, in the language of the page", () => {
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    setLang("en");
    expect(fileProblemText(big)).toContain("limit is 50 MB");
    expect(fileProblemText(big)).toContain("shorter period");
    setLang("fi");
    expect(fileProblemText(big)).toContain("raja on 50 Mt");
  });

  it("says what to do with a file that is too large when unpacked", () => {
    // an empty list of files with one entry of 333 MB
    const v = new DataView(new ArrayBuffer(4 + 46 + 22));
    v.setUint32(0, 0x04034b50, true);
    v.setUint32(4, 0x02014b50, true);
    v.setUint32(4 + 24, 333 * 1024 * 1024, true);
    v.setUint32(50, 0x06054b50, true);
    v.setUint32(50 + 16, 4, true);
    const packed = new Uint8Array(v.buffer);
    setLang("en");
    expect(fileProblemText(packed)).toContain("too large when unpacked (333 MB, the limit is 200 MB)");
    setLang("fi");
    expect(new ProfileEditor(project, "big.xlsx", packed, "").problem()).toContain("purettuna liian suuri (333 Mt, raja on 200 Mt)");
  });

  it("names the line of a quotation mark that is not closed, in the language of the page", () => {
    const file = new TextEncoder().encode('Päivä;Summa;Saaja\n1.2.2024;-1,00;"Prisma\n2.2.2024;-2,00;Lidl\n');
    const ed = new ProfileEditor(project, "bank.csv", file, "");
    setLang("en");
    expect(ed.problem()).toContain('The quotation mark (") on line 2 is not closed');
    setLang("fi");
    expect(ed.problem()).toContain('Rivin 2 lainausmerkki (") jää auki');
  });

  it("says what to do with an empty file, and nothing for a readable one", () => {
    setLang("en");
    expect(fileProblemText(new Uint8Array(0))).toContain("empty");
    expect(fileProblemText(FILE)).toBe("");
    setLang("fi");
  });

  it("shows the too large message, not a raw error, when the editor cannot read the file", () => {
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    const ed = new ProfileEditor(project, "big.csv", big, "");
    expect(ed.problem()).toBe(fileProblemText(big));
  });

  it("shows why a file cannot be read once: in the mapping card, not again in the preview card", () => {
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    const ed = new ProfileEditor(project, "big.csv", big, "");
    const page = ed.render("a", "");
    expect(page.split(fileProblemText(big)).length - 1).toBe(1);
    expect(ed.previewCard("a")).not.toContain(fileProblemText(big));
    expect(ed.previewCard("a")).toContain(t("previewNotRead"));
  });

  it("counts too large and empty files apart from files that only need a profile", () => {
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    const open = [
      { bytes: big, profileId: "" },
      { bytes: new Uint8Array(0), profileId: "p1" },
      { bytes: FILE, profileId: "" },
    ];
    expect(countOpenFiles(open)).toEqual({ unreadable: 2, readError: 0, noProfile: 1 });
  });

  it("counts a file whose profile does not read it as a read error, not as one with no profile", () => {
    expect(countOpenFiles([{ bytes: FILE, profileId: "p1" }])).toEqual({ unreadable: 0, readError: 1, noProfile: 0 });
  });

  it("has one and many forms for every count of files, in both languages", () => {
    for (const lang of ["en", "fi"] as const) {
      setLang(lang);
      for (const [one, many] of [
        ["filesTodoOne", "filesTodo"],
        ["filesReadErrorOne", "filesReadError"],
        ["filesReadyFootOne", "filesReadyFoot"],
        ["toastFilesOne", "toastFiles"],
        ["nFilesOne", "nFiles"],
        // counts of rows in the import steps
        ["nRowsOne", "nRows"],
        ["inGroupsOne", "inGroups"],
        ["problemRowsOne", "problemRows"],
        ["importSumRowsOne", "importSumRows"],
        ["importSumDupsOne", "importSumDups"],
        ["toastTitleOne", "toastTitle"],
        ["toastFixesOne", "toastFixes"],
        ["toastLateOne", "toastLate"],
        ["toastDupsOne", "toastDups"],
        ["fileNewRowsOne", "fileNewRows"],
        ["toFixOne", "toFix"],
      ] as const) {
        expect(plural(1, one, many, { rows: 3 })).not.toMatch(/\(s\)|\{/);
        expect(plural(2, one, many, { rows: 3 })).not.toMatch(/\(s\)|\{/);
      }
    }
    setLang("en");
    expect(plural(1, "filesTodoOne", "filesTodo")).toMatch(/^1 file has/);
    expect(plural(2, "filesTodoOne", "filesTodo")).toMatch(/^2 files have/);
    setLang("fi");
  });

  it("shows a size above the limit for a file just over it", () => {
    setLang("en");
    const over = new Uint8Array(MAX_FILE_BYTES + 300 * 1024);
    expect(fileProblemText(over)).toContain("51 MB, the limit is 50 MB");
    setLang("fi");
  });

  it("has a singular line for exactly one unreadable file, in both languages", () => {
    setLang("en");
    expect(plural(1, "filesUnreadableOne", "filesUnreadable")).toMatch(/^1 file cannot/);
    expect(plural(2, "filesUnreadableOne", "filesUnreadable")).toMatch(/^2 files cannot/);
    setLang("fi");
    expect(plural(1, "filesUnreadableOne", "filesUnreadable")).toMatch(/^1 tiedostoa ei voi lukea/);
    expect(plural(2, "filesUnreadableOne", "filesUnreadable")).toMatch(/^2 tiedostoa ei/);
  });
});

describe("a file whose dates read both as day-month and as month-day", () => {
  const file = (dates: string[]) => new TextEncoder().encode(["Date;Amount;Payee", ...dates.map((d) => `${d};-1,00;Shop`)].join("\r\n"));
  const page = (dates: string[]) => new ProfileEditor(project, "bank.csv", file(dates), "").twoWayDates();

  it("says which way they are read, with the file's first date", () => {
    setLang("en");
    expect(page(["03/04/2026", "12/05/2026"])).toContain(
      "The dates can be read in two ways. Read day first: 03/04/2026 is 3 April 2026. Change the setting if needed.",
    );
  });

  it("says nothing when one date reads one way only", () => {
    setLang("en");
    expect(page(["03/04/2026", "13/05/2026"])).toBe("");
  });
});
