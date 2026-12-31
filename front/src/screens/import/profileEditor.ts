// File profile editor (Tuonti > Tiedostot > Muokkaa): which profile and what it is called, the file
// as is with a role chosen on each column, and the rows as they will be read. The file's format
// (separator, encoding, date and number format) is folded into one line: it is detected, and opens
// by itself only when rows cannot be read. Who owns an account is chosen in Tarkistukset (new
// accounts) and Asetukset › Tilit, not here.
import { isSlowPattern } from "../../engine/categorize";
import { parseDate } from "../../engine/dates";
import { DATE_FORMATS, guessAmounts, guessProfile, patternFromFileName, readsBothWays } from "../../engine/guess";
import { PRESETS } from "../../engine/presets";
import { PREPROCESSORS } from "../../engine/preprocessors";
import { PRE_WHAT } from "../../ui/preprocessors";
import { matchProfile, missingColumns, normalizeRow } from "../../engine/profiles";
import { MAX_FILE_BYTES, MAX_UNPACKED_BYTES, unpackedSize } from "../../engine/limits";
import { isUnreadable, readTable, tableRecords } from "../../engine/read";
import { splitParts } from "../../engine/split";
import { isXlsxName, sheetNames, UnclosedQuoteError } from "../../engine/tables";
import type { SourceProfile, Table } from "../../engine/types";
import type { Project } from "../../storage/project";
import { formatDate, formatMoney, formatPercent } from "../../ui/format";
import { html, option, raw } from "../../ui/html";
import { icon } from "../../ui/icons";
import { rowCutWarning } from "../../ui/rowCut";
import { fmt, locale, plural, t } from "../../ui/texts";
import { infoPop } from "../settings/parts";
import { draftProfile } from "./draftProfile";
import { drawer } from "../../ui/drawer";

/** Values shown for each column of the file. */
const EXAMPLES = 3;
const PREVIEW_ROWS = 8;

/** What is wrong with a file before any file profile is tried (too large, empty), with the next step; "" when nothing. */
export function fileProblemText(bytes: Uint8Array): string {
  const mb = (n: number) => Math.ceil(n / 1024 / 1024);
  if (bytes.length > MAX_FILE_BYTES) return fmt("fileTooLarge", { n: mb(bytes.length), max: mb(MAX_FILE_BYTES) });
  const unpacked = unpackedSize(bytes);
  if (unpacked > MAX_UNPACKED_BYTES) return fmt("fileTooLargeUnpacked", { n: mb(unpacked), max: mb(MAX_UNPACKED_BYTES) });
  return bytes.length === 0 ? t("fileEmpty") : "";
}

/**
 * Splits the files that block the import: those no reading can help (too large, empty), those whose
 * file profile does not read them (the row says Cannot be read), and those that only need a profile.
 */
export function countOpenFiles(open: { bytes: Uint8Array; profileId: string }[]): {
  unreadable: number;
  readError: number;
  noProfile: number;
} {
  const unreadable = open.filter((f) => fileProblemText(f.bytes) !== "").length;
  const noProfile = open.filter((f) => fileProblemText(f.bytes) === "" && f.profileId === "").length;
  return { unreadable, readError: open.length - unreadable - noProfile, noProfile };
}

export class ProfileEditor {
  draft: SourceProfile;
  private table: Table | null = null;
  /** What the reader threw, null when the file reads. */
  private error: unknown = null;
  private readonly sheets: string[];
  /** The saved profile picked from the list ("" while a new profile is made). */
  private picked: string;
  /** The ready-made templates whose columns the file has: a new profile can start from one. */
  readonly templates: SourceProfile[];
  /** What the new profile started from: a template's id, or "" for a guess from the file. */
  private start = "";
  /** The thousands separator is a guess from the values: it is guessed again when they are read another way. */
  private thousandsGuessed = false;

  constructor(
    private readonly project: Project,
    readonly fileName: string,
    private readonly bytes: Uint8Array,
    profileId: string,
    /** Editing one stored profile (no profile list: Save always writes to that profile). */
    private readonly stored = false,
  ) {
    this.sheets = isXlsxName(fileName) ? safeSheets(bytes) : [];
    const existing = project.getProfiles().find((p) => p.id === profileId);
    this.picked = existing?.id ?? "";
    // A template is offered by the file's columns, not by its name: two banks can name their files
    // alike, and a file can have any name.
    this.templates = stored ? [] : PRESETS.filter((p) => fits(fileName, bytes, p));
    if (existing) {
      this.draft = structuredClone(existing);
    } else {
      // of several that fit, the one that also has the file's name
      const ready = matchProfile(fileName, this.templates) ?? this.templates[0];
      this.draft = this.newDraft(ready);
      this.start = ready?.id ?? "";
      this.thousandsGuessed = !ready;
    }
    this.load();
  }

  /**
   * A stored profile with no imported file: there is nothing to read, so only what needs no file
   * can be changed (name, file name pattern, account name).
   */
  private get noFile(): boolean {
    return this.stored && this.fileName === "";
  }

  private load(): void {
    if (this.noFile) return;
    try {
      this.table = readTable(this.fileName, this.bytes, this.draft);
      this.error = null;
    } catch (e) {
      this.table = null;
      this.error = e;
    }
  }

  /** Takes a saved profile (its id), or starts a new one: from a template (its id) or a guess (""). */
  use(choice: string): void {
    const own = this.project.getProfiles().find((p) => p.id === choice);
    const template = this.templates.find((p) => p.id === choice);
    this.draft = own ? structuredClone(own) : this.newDraft(template);
    this.picked = own ? choice : "";
    if (!own) this.start = template?.id ?? "";
    this.thousandsGuessed = !own && !template;
    this.customDate = false;
    this.load();
  }

  /** "Uusi profiili" or "Tallennettu profiili": the saved one is the profile that knows the file's name, else the first. */
  setMode(mode: "new" | "saved"): void {
    if (mode === this.mode) return;
    const saved = this.project.getProfiles();
    this.use(mode === "new" ? this.start : ((matchProfile(this.fileName, saved) ?? saved[0])?.id ?? ""));
  }

  get mode(): "new" | "saved" {
    return this.picked ? "saved" : "new";
  }

  /** True when the profile's file name pattern recognises the open file. */
  recognises(): boolean {
    return matchProfile(this.fileName, [this.draft]) !== undefined;
  }

  /** Under the file name pattern: whether it recognises the open file, so the rule can be checked on the page. */
  patternNote(): string {
    if (this.noFile) return "";
    return t(this.recognises() ? "patternHint" : "patternMisses");
  }

  /** Adds the open file's name to what a saved profile recognises, beside what it recognised before. */
  addPattern(): void {
    const mine = patternFromFileName(this.fileName);
    this.draft.filePattern = this.draft.filePattern ? `${this.draft.filePattern}|${mine}` : mine;
  }

  /**
   * A profile not saved yet, from a ready-made one or guessed from the file. Its id is new (saving
   * it never overwrites a saved profile) and so is its name: "bank", "bank 2", ...
   */
  private newDraft(preset?: SourceProfile): SourceProfile {
    const guessed = draftProfile(this.fileName, this.bytes);
    // a template gives the columns and the reading settings; the name and the file name pattern are
    // the file's own, because a template is taken by the file's columns, not by its name
    const draft = preset
      ? {
          ...structuredClone(preset),
          id: guessed.id,
          name: guessed.name,
          filePattern: guessed.filePattern,
          account: preset.accountColumn ? preset.account : guessed.name,
        }
      : guessed;
    const taken = new Set(this.project.getProfiles().map((p) => p.name.trim()));
    let name = draft.name;
    for (let n = 2; taken.has(name.trim()); n++) name = `${draft.name} ${n}`;
    return { ...draft, name };
  }

  /** The saved profile picked for the file, "" while a new one is made. */
  get choice(): string {
    return this.picked;
  }

  guess(): void {
    this.customDate = false;
    this.load();
    if (this.table) {
      const now = this.draft;
      this.draft = { ...now, ...guessProfile(this.table, now) };
      // the amounts can be in the debit and credit columns, which the guess does not know
      const f = guessAmounts(this.table, this.amountColumns(), now);
      this.draft.decimalSeparator = f.decimalSeparator;
      this.draft.thousandsSeparator = f.thousandsSeparator;
      if (f.thousandsSeparator !== now.thousandsSeparator) this.thousandsGuessed = true;
    }
    this.load();
  }

  /** Applies one form field; returns true when the file must be read again (read options). */
  setField(field: string, value: string): boolean {
    const d = this.draft;
    switch (field) {
      case "name":
        d.name = value;
        return false;
      case "filePattern":
        d.filePattern = value;
        return false;
      case "delimiter":
        d.delimiter = value;
        return true;
      case "encoding":
        d.encoding = value as SourceProfile["encoding"];
        return true;
      case "skipRows":
        d.skipRows = Math.max(0, Number(value) || 0);
        return true;
      case "sheet":
        d.sheet = value;
        return true;
      case "preprocessor":
        if (value) d.preprocessor = value;
        else delete d.preprocessor;
        return true;
      case "dateFormats":
        d.dateFormats = value;
        return false;
      case "dateFormatPick":
        // an example picked sets the format; "muu" keeps it and shows the code to type
        this.customDate = value === "custom";
        if (!this.customDate) d.dateFormats = value;
        return false;
      case "accountName":
        // the account of every row, when no column of the file has it
        d.account = value;
        return false;
      case "sign":
        d.sign = value === "debitCredit" ? { kind: "debitCredit", debit: "", credit: "" } : { kind: value === "flip" ? "flip" : "asis" };
        this.checkThousands();
        return false;
      case "decimalSeparator":
        d.decimalSeparator = value === "." ? "." : ",";
        return false;
      case "thousandsSeparator":
        d.thousandsSeparator = value;
        this.thousandsGuessed = false;
        return false;
    }
    return false;
  }

  /** Reads the file again after a read option changed. */
  reload(): void {
    this.load();
    this.checkThousands();
  }

  /** The columns the amounts are read from. */
  private amountColumns(): string[] {
    const { sign, columns } = this.draft;
    return sign.kind === "debitCredit" ? [sign.debit, sign.credit] : [columns.amount];
  }

  /**
   * After the amounts are read another way: a guessed thousands separator is guessed again; a chosen
   * or saved one stays while every amount can be written with it, else it is guessed again too. A
   * chosen or saved "no separator" stays.
   */
  private checkThousands(): void {
    const d = this.draft;
    if (!this.table || !(this.thousandsGuessed || d.thousandsSeparator)) return;
    const f = guessAmounts(this.table, this.amountColumns(), d, !this.thousandsGuessed);
    const thousands = f.decimalSeparator === d.decimalSeparator ? f.thousandsSeparator : "";
    if (thousands === d.thousandsSeparator) return;
    d.thousandsSeparator = thousands;
    this.thousandsGuessed = true;
  }

  /** Why the file cannot be read, with what to do: the size or empty case in plain words, else the reader's message. */
  private readFailed(): string {
    const e = this.error;
    if (e instanceof UnclosedQuoteError) return fmt("quoteNotClosed", { n: e.line });
    return fileProblemText(this.bytes) || fmt("previewError", { e: e instanceof Error ? e.message : String(e) });
  }

  /** Problems that block saving, or "" when the profile can be saved. */
  problem(): string {
    const d = this.draft;
    if (this.noFile) return "";
    if (!this.table) return this.readFailed();
    const missing = missingColumns(this.table.headers, d);
    if (missing.length) return fmt("colsMissing", { cols: missing.join(", ") });
    if (!d.columns.date) return t("needDateColumn");
    if (d.sign.kind === "debitCredit" ? !d.sign.debit || !d.sign.credit : !d.columns.amount) return t("needAmountColumn");
    if (d.columns.description.length === 0) return t("needDescriptionColumn");
    // one sign for both would read 12.5 as 125
    if (d.thousandsSeparator === d.decimalSeparator) return t("rowsUnreadHint");
    return "";
  }

  /**
   * What is wrong with the name or the file name pattern, shown at the field. Not part of problem():
   * Save stays enabled, and pressing it takes the user to the field. Only a new or changed value is
   * refused, so a saved profile that shares its name or has no pattern can still be edited.
   */
  fieldProblem(): { field: "name" | "filePattern"; text: string } | null {
    const d = this.draft;
    const saved = this.project.getProfiles();
    const before = saved.find((p) => p.id === d.id);
    const name = d.name.trim();
    if (!name) return { field: "name", text: t("needProfileName") };
    if (name !== before?.name.trim() && saved.some((p) => p.id !== d.id && p.name.trim() === name))
      return { field: "name", text: fmt("profileNameTaken", { name }) };
    if (!d.filePattern && before?.filePattern !== "") return { field: "filePattern", text: t("needProfilePattern") };
    if (d.filePattern !== before?.filePattern && isSlowPattern(d.filePattern))
      return { field: "filePattern", text: fmt("slowPattern", { e: d.filePattern }) };
    return null;
  }

  /**
   * For a new profile on a file that a saved one recognises: the new one takes its place
   * (preferProfile in project/service.ts). "" when saving it would not.
   */
  replaceNote(): string {
    const d = this.draft;
    const saved = this.project.getProfiles();
    if (this.stored || saved.some((p) => p.id === d.id) || !matchProfile(this.fileName, [d])) return "";
    const old = matchProfile(this.fileName, saved);
    return old ? fmt("profileReplaces", { name: old.name }) : "";
  }

  /** The reason beside the disabled Save: a file that cannot be read has its reason in the mapping card already. */
  saveNote(): string {
    return this.table ? this.problem() : "";
  }

  // ---- markup

  /** `back`: where the editor was opened from (Tuonti › Tiedostot, or Asetukset › Tiedostoprofiilit); back and Peruuta go there. */
  render(
    defaultOwner: string,
    statusPill: string,
    back: { href: string; label: string } = { href: "#/import/files", label: t("backToFiles") },
  ): string {
    if (this.noFile) {
      const d = this.draft;
      const account = d.accountColumn
        ? ""
        : html`<div class="name-fields">
            <label class="field"
              ><span>${t("fixedAccountName")}</span><input data-pf="accountName" value="${d.account}" /><small
                >${t("accountFixedHint")}</small
              ></label
            >
          </div>`;
      return html` <div class="edit-head">
          <a class="btn sm ghost" href="${back.href}">${raw(icon("arrowL"))}${back.label}</a>${raw(statusPill)}
        </div>
        <div class="edit-stack">
          ${raw(this.identityCard())}
          <section class="card identity">
            ${raw(account)}
            <p class="small muted">${raw(fmt("profileNoFile", { link: html`<a href="#/import/files">${t("importFilesLink")}</a>` }))}</p>
          </section>
        </div>
        <div class="actions flow-next import-bar">
          <a class="btn" href="${back.href}">${t("cancel")}</a><span class="grow"></span>
          <button type="button" class="primary" data-imp="saveProfile">${t("saveProfile")}</button>
        </div>`;
    }
    return html` <div class="edit-head">
        <a class="btn sm ghost" href="${back.href}">${raw(icon("arrowL"))}${back.label}</a>
        <span class="mono">${this.fileName}</span>${raw(statusPill)}
      </div>
      <section class="infobox">
        ${raw(icon("columns"))}
        <div>
          <b>${t("profileInfoTitle")}</b>
          <div class="muted small">
            ${raw(fmt("profileInfoBody", { link: html`<a href="#/settings/profiles">${t("settingsLinkWord")}</a>` }))}
          </div>
        </div>
      </section>
      <div class="edit-stack">
        ${raw(this.identityCard())} ${raw(this.mapCard())}
        <section class="card flush" data-preview>${raw(this.previewCard(defaultOwner))}</section>
      </div>
      <div class="actions flow-next import-bar">
        <a class="btn" href="${back.href}">${t("cancel")}</a><span class="grow"></span>
        <span class="small bad-text" data-problem>${this.saveNote()}</span>
        <button type="button" class="primary" data-imp="saveProfile" ${raw(this.problem() ? "disabled" : "")}>${t("saveProfile")}</button>
      </div>
      ${raw(this.readingOpen ? this.readingDrawer() : "")}`;
  }

  /** What a column is used for in the profile ("" = not used). */
  roleOf(col: string): Role {
    const d = this.draft;
    if (d.columns.date === col) return "date";
    if (d.sign.kind === "debitCredit") {
      if (d.sign.debit === col) return "debit";
      if (d.sign.credit === col) return "credit";
    } else if (d.columns.amount === col) return "amount";
    if (d.accountColumn === col) return "account";
    if (d.columns.description.includes(col)) return "description";
    if (d.columns.info.includes(col)) return "info";
    return "";
  }

  /**
   * Gives a column a role, chosen on the column itself. Date, amount, debit, credit and account
   * belong to one column each (picking one moves it); description and extra info can be several
   * columns, joined in the file's order.
   */
  setRole(col: string, role: Role): void {
    const d = this.draft;
    const amounts = this.amountColumns().join("\n");
    // the column leaves whatever it was
    if (d.columns.date === col) d.columns.date = "";
    if (d.columns.amount === col) d.columns.amount = "";
    if (d.sign.kind === "debitCredit") {
      if (d.sign.debit === col) d.sign.debit = "";
      if (d.sign.credit === col) d.sign.credit = "";
    }
    if (d.accountColumn === col) delete d.accountColumn;
    d.columns.description = d.columns.description.filter((c) => c !== col);
    d.columns.info = d.columns.info.filter((c) => c !== col);
    const order = this.table?.headers ?? [];
    const inOrder = (cols: string[]) => [...cols, col].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    switch (role) {
      case "date":
        d.columns.date = col;
        break;
      case "amount":
        d.columns.amount = col;
        break;
      case "debit":
        if (d.sign.kind === "debitCredit") d.sign.debit = col;
        break;
      case "credit":
        if (d.sign.kind === "debitCredit") d.sign.credit = col;
        break;
      case "account":
        d.accountColumn = col;
        break;
      case "description":
        d.columns.description = inOrder(d.columns.description);
        break;
      case "info":
        d.columns.info = inOrder(d.columns.info);
        break;
    }
    if (this.amountColumns().join("\n") !== amounts) this.checkThousands();
  }

  /**
   * 1. Which profile. First the choice: a new profile or a saved one. A new one says what it starts
   * from (a template whose columns the file has, or a guess) and has its name and file name pattern.
   * A saved one is picked from a list and has nothing to fill. The editor of a stored profile has
   * the fields only.
   */
  private identityCard(): string {
    const d = this.draft;
    const own = this.project.getProfiles();
    const saved = !this.stored && this.mode === "saved";
    const modeBtn = (mode: "new" | "saved", label: string) =>
      html`<button
        type="button"
        class="${this.mode === mode ? "on" : ""}"
        aria-pressed="${this.mode === mode}"
        data-imp="profileMode"
        data-mode="${mode}"
      >
        ${label}
      </button>`;
    // with no saved profile there is nothing to choose between
    const modes =
      this.stored || own.length === 0
        ? ""
        : html`<div class="seg" role="group" aria-label="${t("profileLabel")}">
            ${raw(modeBtn("new", t("profileModeNew")))} ${raw(modeBtn("saved", t("profileModeSaved")))}
          </div>`;
    if (saved) {
      const knows = this.recognises();
      const list = select(
        "use",
        own.map((p) => [p.id, p.name] as [string, string]),
        this.picked,
        t("profileLabel"),
      );
      const line = knows
        ? html`<small>${raw(fmt("patternOf", { pattern: html`<span class="mono">${d.filePattern}</span>` }))}</small>`
        : html`<small>${t("patternMisses")}</small
            ><button type="button" class="sm" data-imp="addPattern">${raw(icon("plus"))}${t("patternAdd")}</button>`;
      return html`<section class="card identity">
        <h3>${t("nameTitle")}</h3>
        ${raw(modes)}
        <div class="name-fields"><div class="field">${raw(list)}${raw(line)}</div></div>
      </section>`;
    }
    const error = this.fieldProblem();
    const errorOf = (field: "name" | "filePattern") => (error?.field === field ? error.text : "");
    const note = this.replaceNote();
    // how the new profile starts: a choice only when the file has a template's columns
    const from = this.templates.find((p) => p.id === this.start);
    const startOpts: [string, string][] = [
      ...this.templates.map((p) => [p.id, fmt("templateProfile", { name: p.name })] as [string, string]),
      ["", t("guessFromFile")],
    ];
    const startField = this.templates.length
      ? html`<label class="field"
          ><span>${t("profileStart")}</span>${raw(select("start", startOpts, this.start))}<small
            >${t(from ? "startFromTemplate" : "startFromGuess")}</small
          ></label
        >`
      : "";
    // no template fits: nothing to choose, one line says where the columns came from
    const startNote = this.stored || this.templates.length ? "" : html`<p class="small muted">${t("startFromGuess")}</p>`;
    const fields = html`<div class="name-fields">
      <label class="field"
        ><span>${t("fieldName")}</span><input data-pf="name" value="${d.name}" spellcheck="false" /><small
          class="req"
          data-field-error="name"
          ${raw(errorOf("name") ? "" : "hidden")}
          >${errorOf("name")}</small
        ></label
      >
      <label class="field"
        ><span>${t("fieldPattern")}</span><input class="mono" data-pf="filePattern" value="${d.filePattern}" spellcheck="false" /><small
          data-pattern-note
          >${this.patternNote()}</small
        ><small data-replace-note ${raw(note ? "" : "hidden")}>${note}</small
        ><small class="req" data-field-error="filePattern" ${raw(errorOf("filePattern") ? "" : "hidden")}
          >${errorOf("filePattern")}</small
        ></label
      >
    </div>`;
    return html`<section class="card identity">
      <h3>${t("nameTitle")}</h3>
      ${raw(modes)} ${raw(startField ? html`<div class="name-fields">${raw(startField)}</div>` : startNote)} ${raw(fields)}
    </section>`;
  }

  /**
   * 2. The file as it is, with a choice on every column of what it is: the user recognises
   * "15.11.2024" and "-153,76" more easily than a header name. Under it the two choices that are
   * not columns (the sign, and the account name when no column has it), then the file's format,
   * folded into one line unless the rows cannot be read.
   */
  private mapCard(): string {
    const tb = this.table;
    const d = this.draft;
    // why the columns are chosen: behind an (i), so the card starts with the task, not with text
    const why = infoPop(t("mapWhyTitle"), [
      t("mapWhy"),
      fmt("mapHowWhen", { a: t("fieldDate"), b: t("fieldAmount") }),
      fmt("mapHowWhat", { a: t("fieldDescription"), b: t("fieldInfo") }),
      fmt("mapHowWho", { a: t("colAccount") }),
    ]);
    const head = html`<div class="map-head">
      <h3>${t("mapTitle")}</h3>
      ${raw(why)}
    </div>`;
    if (!tb)
      return html`<section class="card flush">
        <div class="map-top">${raw(head)}</div>
        <div class="map-source">${raw(this.readingRow())}</div>
        <div class="note err small map-error">${this.readFailed()}</div>
      </section>`;
    const roles: [Role, string][] = [
      ["", t("roleNone")],
      ["date", t("fieldDate")],
      ["description", t("fieldDescription")],
      ["info", t("fieldInfo")],
      ...(d.sign.kind === "debitCredit"
        ? ([
            ["debit", t("fieldDebit")],
            ["credit", t("fieldCredit")],
          ] as [Role, string][])
        : ([["amount", t("fieldAmount")]] as [Role, string][])),
      ["account", t("colAccount")],
    ];
    const cols = tb.headers;
    // one line per column of the file: its name, what it is, and a few of its values. The name and
    // the choice sit side by side; the values are there to recognise the column by.
    const examples = (j: number) => {
      const seen: string[] = [];
      for (const r of tb.rows) {
        const v = (r[j] ?? "").trim();
        if (v && !seen.includes(v)) seen.push(v);
        if (seen.length === EXAMPLES) break;
      }
      return seen;
    };
    const line = (c: string, j: number) => {
      const r = this.roleOf(c);
      const ex = examples(j);
      return html`<li class="col-line ${r ? "used" : ""}">
        <span class="col-name mono">${c}</span>
        <span class="col-ex mono small">${ex.length ? ex.join(" · ") : t("colEmpty")}</span>
        <select data-role-col="${c}" aria-label="${fmt("roleOfColumn", { c })}">
          ${raw(roles.map(([v, l]) => option(v, l, v === r)).join(""))}
        </select>
      </li>`;
    };
    // the file on the left (its column and what is in it), where it goes in FiRe on the right
    const table = html`<div class="col-head small muted" aria-hidden="true">
        <span class="col-group">${t("colGroupFile")}</span><span class="col-group data">${t("colGroupData")}</span>
        <span>${t("colColumn")}</span><span>${t("colExamples")}</span><span>${t("colUse")}</span>
      </div>
      <ul class="col-list">
        ${raw(cols.map(line).join(""))}
      </ul>`;
    const sign = select(
      "sign",
      [
        ["asis", t("signAsis")],
        ["flip", t("signFlip")],
        ["debitCredit", t("signDebitCredit")],
      ],
      d.sign.kind,
    );
    const account = d.accountColumn
      ? ""
      : html`<label class="field"
          ><span>${t("fixedAccountName")}</span><input data-pf="accountName" value="${d.account}" /><small
            >${t("accountFixedHint")}</small
          ></label
        >`;
    const check = this.columnCheck(cols);
    return html`<section class="card flush">
      <div class="map-top">${raw(head)}</div>
      <!-- the reading settings first: they decide what the columns are -->
      <div class="map-source">${raw(this.readingRow())}</div>
      ${raw(this.statusLine(cols.length, tb.rows.length, tb.cut))} ${raw(check)} ${raw(table)}
      <div class="map-foot">
        <div class="map-fields">
          <label class="field"><span>${t("fieldSign")}</span>${raw(sign)}</label>
          ${raw(account)}
        </div>
      </div>
    </section>`;
  }

  /**
   * One chip per field, so what is done and what is missing shows at a glance: "✓ Selite: Saaja +
   * Viesti" for a field set (several columns are joined, in the file's order), an orange chip for a
   * field every profile needs, a quiet one for an optional field left out.
   */
  private statusLine(columns: number, rows: number, cut: Table["cut"]): string {
    const d = this.draft;
    const chip = (state: "ok" | "todo" | "off", text: string) =>
      html`<li class="chip-${state}">
        ${raw(state === "ok" ? icon("check") : state === "todo" ? icon("alert") : "")}<span>${text}</span>
      </li>`;
    const field = (label: string, cols: string[], needed: boolean) =>
      cols.length
        ? chip("ok", fmt("statusSet", { f: label, c: cols.join(" + ") }))
        : needed
          ? chip("todo", fmt("statusTodo", { f: label }))
          : chip("off", fmt("statusOff", { f: label }));
    const one = (c: string) => (c ? [c] : []);
    const amount =
      d.sign.kind === "debitCredit"
        ? field(t("fieldDebit"), one(d.sign.debit), true) + field(t("fieldCredit"), one(d.sign.credit), true)
        : field(t("fieldAmount"), one(d.columns.amount), true);
    const account = d.accountColumn
      ? field(t("colAccount"), [d.accountColumn], false)
      : chip(
          d.account.trim() ? "ok" : "todo",
          d.account.trim()
            ? fmt("statusSet", { f: t("fixedAccountName"), c: d.account })
            : fmt("statusNoAccount", { f: t("fixedAccountName") }),
        );
    return html`<div class="map-status">
      <p class="small muted map-status-title">${t("statusTitle")}</p>
      <ul>
        ${raw(field(t("fieldDate"), one(d.columns.date), true))} ${raw(field(t("fieldDescription"), d.columns.description, true))}
        ${raw(amount)} ${raw(field(t("fieldInfo"), d.columns.info, false))} ${raw(account)}
      </ul>
      <span class="small muted">${plural(columns, "colsCountOne", "colsCount")} · ${fmt("rowsCount", { n: rows })}</span>
      ${raw(rowCutWarning(cut))}
    </div>`;
  }

  /**
   * What is wrong, said above the columns: columns the profile names that the file does not have
   * (another bank's file, or a wrong separator), a file read as one column (almost always a wrong
   * separator), and rows whose date or amount cannot be read (the date or number format). Each
   * comes with a button to the reading settings. The fields still to choose show in the status line.
   */
  private columnCheck(cols: string[]): string {
    const { errors, rowsOnly } = this.readingProblems(cols);
    if (!errors.length) return "";
    const hint = rowsOnly ? t("rowsUnreadHint") : t("colsCheckReading");
    // columns the file does not have are on no line of the list: this takes them out of the profile
    // (not when the file reads as one column: then the separator is wrong, not the profile)
    const drop =
      cols.length > 1 && missingColumns(cols, this.draft).length
        ? html`<button type="button" class="sm" data-imp="dropMissing">${raw(icon("trash"))}${t("colsDropMissing")}</button>`
        : "";
    return html`<ul class="map-check small">
      ${raw(errors.map((e) => html`<li class="bad-text">${raw(icon("alert"))}<span>${e}</span></li>`).join(""))}
      <li class="muted"><span>${hint}</span></li>
      <li>
        <button type="button" class="sm" data-imp="readingOpen">${raw(icon("pencil"))}${t("readingChange")}</button>
        ${raw(drop)}
      </li>
    </ul>`;
  }

  /**
   * Takes out of the profile every column the file does not have (another bank's file, or a bank
   * that changed its export): such a column has no line to change its role on, and it blocks saving.
   */
  dropMissing(): void {
    const d = this.draft;
    const has = (c: string) => this.table?.headers.includes(c) ?? true;
    if (!has(d.columns.date)) d.columns.date = "";
    if (!has(d.columns.amount)) d.columns.amount = "";
    if (d.sign.kind === "debitCredit") {
      if (!has(d.sign.debit)) d.sign.debit = "";
      if (!has(d.sign.credit)) d.sign.credit = "";
    }
    if (d.accountColumn && !has(d.accountColumn)) delete d.accountColumn;
    d.columns.description = d.columns.description.filter(has);
    d.columns.info = d.columns.info.filter(has);
  }

  /**
   * What the reading settings give that is wrong, the likely cause first: columns the profile
   * names that are not in the file, the file read as one column, then rows whose date or amount
   * cannot be read (asked only when the columns match). `rowsOnly`: only the last kind.
   */
  private readingProblems(cols: string[]): { errors: string[]; rowsOnly: boolean } {
    const errors: string[] = [];
    const missing = missingColumns(cols, this.draft);
    if (missing.length) errors.push(fmt("colsMissing", { cols: missing.join(", ") }));
    const oneColumn = cols.length === 1;
    if (oneColumn) errors.push(t("colsOnlyOne"));
    const bad = missing.length === 0 && !oneColumn ? this.unreadRows() : 0;
    if (bad) errors.push(fmt("rowsUnread", { n: bad }));
    return { errors, rowsOnly: bad > 0 && errors.length === 1 };
  }

  /** The reading settings' editor is open (a drawer, as every editor in the app). */
  readingOpen = false;
  /** The reading settings as they were when the editor opened, for Peruuta. */
  private readingSnap: Partial<SourceProfile> | null = null;
  /** Whether the date format was typed by hand when the editor opened. */
  private readingSnapCustom = false;
  /** Whether the thousands separator was a guess when the editor opened. */
  private readingSnapGuessed = false;
  /** The date format is typed by hand (a format the examples do not list). */
  private customDate = false;

  private static readonly READING = [
    "delimiter",
    "encoding",
    "skipRows",
    "sheet",
    "preprocessor",
    "dateFormats",
    "decimalSeparator",
    "thousandsSeparator",
  ] as const;

  openReading(): void {
    const d = this.draft;
    this.readingSnap = Object.fromEntries(ProfileEditor.READING.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
    this.readingSnapCustom = this.customDate;
    this.readingSnapGuessed = this.thousandsGuessed;
    this.readingOpen = true;
  }

  /** Käytä: the settings stay (they are saved with the profile); the editor closes. */
  applyReading(): void {
    this.readingOpen = false;
    this.readingSnap = null;
  }

  /** Something was changed in the reading settings since their editor opened (Peruuta then asks first). */
  readingChanged(): boolean {
    const snap = this.readingSnap;
    if (!snap) return false;
    const d = this.draft as unknown as Record<string, unknown>;
    return ProfileEditor.READING.some((k) => d[k] !== (snap as Record<string, unknown>)[k]) || this.customDate !== this.readingSnapCustom;
  }

  /** Peruuta: the settings as they were, the file read again with them. */
  cancelReading(): void {
    const snap = this.readingSnap;
    if (snap) {
      const d = this.draft as unknown as Record<string, unknown>;
      for (const k of ProfileEditor.READING) {
        if (k in snap) d[k] = snap[k];
        else delete d[k];
      }
      this.customDate = this.readingSnapCustom;
      this.thousandsGuessed = this.readingSnapGuessed;
      this.load();
    }
    this.readingOpen = false;
    this.readingSnap = null;
  }

  /** How many rows cannot be read: their date or amount fails with these settings (0 while those columns are not chosen). */
  private unreadRows(): number {
    if (!this.table) return 0;
    // with the date or amount column not chosen yet, the rows fail for that reason, not the reading
    const d = this.draft;
    const amount = d.sign.kind === "debitCredit" ? d.sign.debit && d.sign.credit : d.columns.amount;
    if (!d.columns.date || !amount) return 0;
    // asked several times per redraw (the panel, the error box, the editor): counted once per draft and file read
    const key = JSON.stringify(d);
    if (this.unreadCache?.table === this.table && this.unreadCache.key === key) return this.unreadCache.n;
    const n = tableRecords(this.table).filter((c) => isUnreadable(normalizeRow(c, this.draft))).length;
    this.unreadCache = { table: this.table, key, n };
    return n;
  }

  private unreadCache: { table: Table; key: string; n: number } | null = null;

  /** The choices of the reading settings, shared by the summary line and the editor. */
  private readingChoices() {
    return {
      delims: [
        ["auto", t("delimiterAuto")],
        [";", t("delimSemicolon")],
        [",", t("delimComma")],
        ["\\t", t("delimiterTab")],
        ["|", "|"],
      ] as [string, string][],
      encodings: [
        ["auto", t("encodingAuto")],
        ["utf-8", "UTF-8"],
        ["utf-16le", "UTF-16 LE"],
        ["utf-16be", "UTF-16 BE"],
        ["windows-1252", "Windows-1252"],
      ] as [string, string][],
      decimals: [
        [",", t("decComma")],
        [".", t("decPoint")],
      ] as [string, string][],
      thousands: [
        ["", t("thousandsNone")],
        [".", "."],
        [",", ","],
        ["'", "'"],
      ] as [string, string][],
    };
  }

  /**
   * The file's reading settings (separator, encoding, rows to skip, date and number format) as one
   * line, with a pen that opens them in the editor. Detected from the file, so usually right.
   */
  private readingRow(): string {
    const d = this.draft;
    const xlsx = isXlsxName(this.fileName);
    const c = this.readingChoices();
    const delim = d.delimiter === "\t" ? "\\t" : d.delimiter;
    const label = (opts: [string, string][], v: string) => opts.find(([x]) => x === v)?.[1] ?? v;
    const pre = d.preprocessor ? PREPROCESSORS.find((x) => x.id === d.preprocessor) : undefined;
    // only what tells this file apart (no "0 rows skipped", no "no thousands separator")
    const summary = [
      xlsx ? `${t("fieldSheet")}: ${d.sheet || (this.sheets[0] ?? "")}` : `${t("fieldDelimiter")}: ${label(c.delims, delim)}`,
      xlsx ? "" : `${t("fieldEncoding")}: ${label(c.encodings, d.encoding)}`,
      d.skipRows ? fmt("skipRowsN", { n: d.skipRows }) : "",
      pre ? `${t("fieldPreprocessor")}: ${pre.name}` : "",
      `${t("fieldDate")}: ${dateExample(d.dateFormats)}`,
      `${t("fieldDecimal")}: ${label(c.decimals, d.decimalSeparator)}`,
      d.thousandsSeparator ? `${t("fieldThousands")}: ${d.thousandsSeparator}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    // a panel: whether the file reads with these settings (check or alert), the settings as its
    // subtitle, and its two actions: guess them (and the columns) from the file, or edit them
    const ok = this.table !== null && this.readingProblems(this.table.headers).errors.length === 0;
    return html`<div class="reading-panel ${ok ? "ok" : "warn"}">
      <span class="reading-icon">${raw(icon(ok ? "check" : "alert"))}</span>
      <div class="reading-text">
        <b>${t("formatTitle")}</b>
        <span class="small muted">${summary}</span>${raw(this.twoWayDates())}
      </div>
      <div class="reading-actions">
        <button type="button" class="sm" data-imp="guess" title="${t("guessHint")}">${raw(icon("wand"))}${t("guessFromFile")}</button>
        <button type="button" class="sm" data-imp="readingOpen" title="${t("readingChange")}">${raw(icon("pencil"))}${t("edit")}</button>
      </div>
    </div>`;
  }

  /**
   * The line that says which way the dates are read, while both ways fit every row of the file: the
   * guess takes day first, and nothing else on the page points at it. "" when one way fits.
   */
  twoWayDates(): string {
    const d = this.draft;
    const at = this.table?.headers.indexOf(d.columns.date) ?? -1;
    if (!this.table || at < 0) return "";
    const example = readsBothWays(
      this.table.rows.map((r) => r[at] ?? ""),
      d.dateFormats,
    );
    const iso = example === null ? null : parseDate(example, d.dateFormats);
    if (example === null || iso === null) return "";
    const date = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`),
    );
    const key = d.dateFormats.indexOf("%d") < d.dateFormats.indexOf("%m") ? "datesTwoWaysDay" : "datesTwoWaysMonth";
    return html`<span class="small warn-text">${fmt(key, { raw: example, date })}</span>`;
  }

  /**
   * Under the reading settings' fields: what they give right now (the file's size, or what fails),
   * so a change shows its effect without closing the editor. Redrawn alone while a field is typed in.
   */
  readingResult(): string {
    if (!this.table) return html`<p class="small bad-text">${this.readFailed()}</p>`;
    const problems = this.readingProblems(this.table.headers).errors;
    if (problems.length) return html`<p class="small bad-text">${problems.join(" ")}</p>`;
    return html`<p class="small muted">
      ${fmt("readingResult", { c: plural(this.table.headers.length, "colsCountOne", "colsCount"), n: this.table.rows.length })}
    </p>`;
  }

  /** The reading settings' fields in the editor drawer. */
  private readingDrawer(): string {
    const d = this.draft;
    const xlsx = isXlsxName(this.fileName);
    const c = this.readingChoices();
    const delim = d.delimiter === "\t" ? "\\t" : d.delimiter;
    const pre = d.preprocessor ? PREPROCESSORS.find((x) => x.id === d.preprocessor) : undefined;
    const field = (labelText: string, control: string, hint = "") =>
      html`<label class="field"><span>${labelText}</span>${raw(control)}${raw(hint ? html`<small>${hint}</small>` : "")}</label>`;
    const known = DATE_FORMATS.includes(d.dateFormats) && !this.customDate;
    const dateOpts: [string, string][] = [...DATE_FORMATS.map((f) => [f, dateExample(f)] as [string, string]), ["custom", t("dateCustom")]];
    const sample = this.table && d.columns.date ? (tableRecords(this.table)[0]?.[d.columns.date] ?? "") : "";
    const group = (title: string, fields: string[]) =>
      html`<div class="field-group">
        <div class="group-label">${title}</div>
        <div class="field-grid n2">${raw(fields.filter(Boolean).join(""))}</div>
      </div>`;
    const file = group(t("readingFile"), [
      xlsx ? "" : field(t("fieldDelimiter"), select("delimiter", c.delims, delim)),
      xlsx ? "" : field(t("fieldEncoding"), select("encoding", c.encodings, d.encoding)),
      xlsx
        ? field(
            t("fieldSheet"),
            select(
              "sheet",
              this.sheets.map((x) => [x, x] as [string, string]),
              d.sheet || (this.sheets[0] ?? ""),
            ),
            t("sheetHint"),
          )
        : "",
      field(t("fieldSkipRows"), html`<input type="number" min="0" data-pf="skipRows" value="${d.skipRows}" />`, t("skipRowsHint")),
      xlsx
        ? ""
        : field(
            t("fieldPreprocessor"),
            select(
              "preprocessor",
              [["", t("noPreprocessor")], ...PREPROCESSORS.map((p) => [p.id, p.name] as [string, string])],
              d.preprocessor ?? "",
            ),
            t("preprocessorHint"),
          ),
    ]);
    const values = group(t("readingValues"), [
      field(
        t("fieldDateFormats"),
        select("dateFormatPick", dateOpts, known ? d.dateFormats : "custom"),
        sample ? fmt("dateInFile", { v: sample }) : "",
      ),
      known
        ? ""
        : field(t("dateFormatCode"), html`<input class="mono" data-pf="dateFormats" value="${d.dateFormats}" />`, t("dateFormatHint")),
      field(t("fieldDecimal"), select("decimalSeparator", c.decimals, d.decimalSeparator)),
      field(t("fieldThousands"), select("thousandsSeparator", c.thousands, d.thousandsSeparator), t("thousandsHint")),
    ]);
    const preNote =
      !xlsx && pre
        ? html`<p class="small muted">
            ${raw(
              fmt("preprocessorOn", {
                name: html`<b>${pre.name}</b>`,
                what: t(PRE_WHAT[pre.id] ?? "preUnknown"),
                link: html`<a href="#/settings/scripts">${t("tabScripts")}</a>`,
              }),
            )}
          </p>`
        : "";
    // what the settings give right now, so a change shows its effect without closing the editor
    return drawer({
      title: t("formatTitle"),
      body: file + values + preNote + html`<div data-reading-result>${raw(this.readingResult())}</div>`,
      save: 'data-imp="readingApply"',
      cancel: 'data-imp="readingCancel"',
      saveLabel: t("apply"),
    });
  }
  previewCard(defaultOwner: string): string {
    if (!this.table)
      // the reason is in the mapping card above, once: here only why there is nothing to show
      return html`<div class="preview-head"><h3>${t("previewTitle3")}</h3></div>
        <p class="small muted preview-sub">${t("previewNotRead")}</p>`;
    const records = tableRecords(this.table);
    const rows = records.map((c) => normalizeRow(c, this.draft));
    const dateErrors = rows.filter((r) => r.date === null).length;
    const amountErrors = rows.filter((r) => r.amount === null).length;
    // a row with a bad date and a bad amount is one row that cannot be read
    const unread = rows.filter(isUnreadable).length;
    const ok = unread === 0;
    const splits = this.project.getSplits();
    const owners = this.project.getSettings().accountOwners;
    const owner = (account: string, date: string | null) =>
      date
        ? splitParts(account, date, splits, defaultOwner, owners)
            .map((p) => (p.split && p.share < 1 ? `${p.owner} ${formatPercent(p.share, { digits: 1, trim: true })}` : p.owner))
            .join(" · ")
        : "";
    const body = rows
      .slice(0, PREVIEW_ROWS)
      .map(
        (r, i) =>
          html`<tr>
            <td class="num ${r.date === null ? "bad-text" : ""}">
              ${r.date === null ? (records[i]?.[this.draft.columns.date] ?? "?") : formatDate(r.date)}
            </td>
            <td>${r.description}</td>
            <td class="muted">${r.info}</td>
            <td>${r.account}</td>
            <td class="muted">${owner(r.account, r.date)}</td>
            <td class="num ${r.amount === null ? "bad-text" : ""}">${r.amount === null ? "?" : formatMoney(r.amount)}</td>
          </tr>`,
      )
      .join("");
    return html`<div class="preview-head">
        <h3>${t("previewTitle3")}</h3>
        <span class="pill ${ok ? "ok" : "warn"}"
          >${raw(icon(ok ? "check" : "alert"))}${fmt(ok ? "previewOk" : "previewProblems", { n: rows.length, e: unread })}</span
        >
      </div>
      <div class="small muted preview-sub">${fmt("previewSub", { d: dateErrors, a: amountErrors })}</div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>${t("colDate")}</th>
              <th>${t("colDescription")}</th>
              <th>${t("colInfo")}</th>
              <th>${t("colAccount")}</th>
              <th>${t("colOwner")}</th>
              <th class="num">${t("colAmount")}</th>
            </tr>
          </thead>
          <tbody>
            ${raw(body)}
          </tbody>
        </table>
      </div>
      <div class="small muted preview-sub">${fmt("showingNofM", { a: Math.min(PREVIEW_ROWS, rows.length), n: rows.length })}</div>`;
  }
}

/** What a column of the file is used for ("" = not used). */
export type Role = "" | "date" | "description" | "info" | "amount" | "debit" | "credit" | "account";

/** A select for one profile field (data-pf). */
function select(field: string, options: [string, string][], value: string, label = ""): string {
  return html`<select data-pf="${field}" ${raw(label ? html`aria-label="${label}"` : "")}>
    ${raw(options.map(([v, l]) => option(v, l, v === value)).join(""))}
  </select>`;
}

/**
 * A date format shown as the last day of 2026 written in it ("%d.%m.%Y" is "31.12.2026"): people
 * recognise a date, not a format code. Several formats (a|b) read "a / b".
 */
export function dateExample(formats: string): string {
  const parts: Record<string, string> = { d: "31", m: "12", Y: "2026", y: "26", H: "14", M: "05", S: "09", f: "000" };
  return formats
    .split("|")
    .map((f) => f.replace(/%([dmYyHMSf])/g, (_, k: string) => parts[k] ?? ""))
    .join(" / ");
}

function safeSheets(bytes: Uint8Array): string[] {
  try {
    return sheetNames(bytes);
  } catch {
    return [];
  }
}

/**
 * True when the profile reads the file: every column it maps is there, and a row gives a date and
 * an amount (a preprocessor returns its own columns for any file, so the columns alone do not tell).
 */
function fits(fileName: string, bytes: Uint8Array, profile: SourceProfile): boolean {
  try {
    const table = readTable(fileName, bytes, profile);
    if (missingColumns(table.headers, profile).length > 0) return false;
    return tableRecords(table).some((c) => {
      const r = normalizeRow(c, profile);
      return r.date !== null && r.amount !== null;
    });
  } catch {
    return false;
  }
}
