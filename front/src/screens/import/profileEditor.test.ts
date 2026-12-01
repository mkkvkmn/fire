// The file profile editor's column roles and date examples (no DOM).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Project } from "../../storage/project";
import { fmt, plural, setLang, t } from "../../ui/texts";
import { MAX_FILE_BYTES } from "../../engine/limits";
import { countOpenFiles, dateExample, fileProblemText, ProfileEditor } from "./profileEditor";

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
