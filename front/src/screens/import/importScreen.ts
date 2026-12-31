// Tuonti: a three-step flow. Tiedostot (drop files, give each a file profile), Luokittelu (a
// luokittelusääntö for each group of uncategorised rows) and Korjaukset (decisions, corrections for
// single rows, a preview of every staged row, and Tuo rivit). Nothing is written to the project's
// rows before Tuo rivit; rules and file profiles are saved as they are made.
import { ask } from "../../ui/dialog";
import {
  matchesSearch,
  visibleGroups,
  type ClassifiedLine,
  type ClassifiedLists,
  type FlowStep,
  type ImportFlow,
  type RowGroup,
} from "../../app/importFlow";
import type { Session } from "../../app/session";
import { amountMatchOf, type Categorizable } from "../../engine/categorize";
import type { AmountMatch, Fix, FixPart, LedgerRow, Rule, SourceRow } from "../../engine/types";
import type { ForeignCurrency } from "../../engine/currency";
import { isTableFileName, TABLE_FILE_ENDINGS } from "../../engine/tables";
import type { RuleOrigin } from "../settingsScreen";
import { acceptLate, decideDuplicates, deleteFix, dropInvalid, ignoreLate, members, newerRow, updateProfile } from "../../project/service";
import type { Project } from "../../storage/project";
import { pickWithInput } from "../../storage/projectFile";
import { runBusy } from "../../ui/busy";
import { bindCombos, combo, type ComboOption } from "../../ui/combo";
import { categoryOptions } from "../../ui/reserved";
import { RESERVED_PATHS } from "../../engine/reserved";
import { listOrMigration } from "../../project/categories";
import { dupSection, invalidSection, lateSection, orphanSection, ownerSection } from "./checks";
import { formatCount, formatDate, formatInput, formatMoney } from "../../ui/format";
import { CLASSES, CLASS_LABEL, classification } from "../../ui/classification";
import { html, option, raw } from "../../ui/html";
import { rowCutWarning } from "../../ui/rowCut";
import { parseNumber } from "../../ui/numberField";
import { icon } from "../../ui/icons";
import { stepper, STEP_LABEL, type ShellContext } from "../../ui/shell";
import { fmt, plural, t, type TextKey } from "../../ui/texts";
import { RECENT_FILES, refocusShowMore, showMoreFoot } from "../../ui/showMore";
import { showToast } from "../../ui/toast";
import { keepTableRoles } from "../../ui/tableRoles";
import { countOpenFiles, fileProblemText, ProfileEditor, type Role } from "./profileEditor";

const ACCEPT = TABLE_FILE_ENDINGS.map((e) => `.${e}`).join(",");
/** Rows (staged rows, groups) a table draws at first and adds per "Show more". */
const PAGE = 50;

/** The line under a file's name when a currency column marks rows as another currency than the euro; "" when none. */
function foreignCurrencyWarning(foreign: readonly ForeignCurrency[]): string {
  if (foreign.length === 0) return "";
  const n = foreign.reduce((s, f) => s + f.rows, 0);
  const list = foreign.map((f) => f.currency).join(", ");
  return html`<div class="small warn-text">${plural(n, "foreignCurrencyOne", "foreignCurrency", { n: formatCount(n), list })}</div>`;
}

/** "5 riviä 2 ryhmässä", with the singular of each word for a count of one. */
function rowsInGroups(rows: number, groups: number): string {
  return `${plural(rows, "nRowsOne", "nRows", { n: formatCount(rows) })} ${plural(groups, "inGroupsOne", "inGroups", { n: formatCount(groups) })}`;
}

type Quick = "all" | "fixed" | "dup" | "late";

export class ImportScreen {
  /** Open file profile editor: for a staged file (key), or for a stored profile (key -1). */
  private editor: { key: number; profileId?: string; ed: ProfileEditor } | null = null;
  /** Group whose Luo luokittelusääntö button opened the rule editor (Asetukset); the focus returns to it. */
  private ruleFor: { key: string; id: string; act: string; index: number } | null = null;
  /** The list of the new classified rows shows its groups (closed until asked, so the Next button stays in view). */
  private showClassified = false;
  /** How many classified lines are drawn ("Näytä lisää" adds a page). */
  private classifiedLimit = PAGE;
  /** The list of the rows the project already has shows its groups (closed until asked: it is not what this import adds). */
  private showOld = false;
  private oldLimit = PAGE;
  /** The last rule saved here: its number, and the rows and groups it took off the list (until the page is left). */
  private lastSaved: { id: string; rows: number; groups: number } | null = null;
  /** Search over the Luokittelu groups, and how many of the matching groups are drawn. */
  private groupQuery = "";
  private groupLimit = PAGE;
  /** Staged row whose correction (or split) editor is open. */
  private fixFor: { txId: string; mode: "fix" | "split" } | null = null;
  private parts: FixPart[] = [];
  private quick: Quick = "all";
  private search = "";
  /** Every imported file in the list, not only the newest. */
  private allFiles = false;
  /** Filter for the file list: name or file profile. */
  private fileQuery = "";
  private fileFilter = "";
  private limit = PAGE;
  /** The project the searches above were typed for: another project starts them empty. */
  private searchFor: Project | null = null;
  private ctx: ShellContext | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly session: Session,
    private readonly flow: ImportFlow,
    /** Asetukset' rule editor, where Luo luokittelusääntö drafts the new rule. */
    private readonly rules: {
      startRule(input: Categorizable & { amountMatch?: AmountMatch }, back: string, extraRows: SourceRow[], origin: RuleOrigin): void;
      editRule(id: string, back: string, extraRows: SourceRow[], origin: RuleOrigin): void;
      readonly ruleOverlay: boolean;
    },
  ) {
    root.addEventListener("click", (e) => void this.onClick(e));
    root.addEventListener("change", (e) => this.onChange(e));
    root.addEventListener("input", (e) => this.onInput(e));
    // details do not bubble their toggle: listen while capturing. Opening draws the table (lazy).
    root.addEventListener(
      "toggle",
      (e) => {
        const el = e.target as HTMLDetailsElement;
        if (el.matches?.("[data-classified-old]")) {
          if (el.open === this.showOld) return;
          this.showOld = el.open;
          if (el.open) this.redraw();
          return;
        }
        if (!el.matches?.("[data-classified]") || el.open === this.showClassified) return;
        this.showClassified = el.open;
        if (el.open) this.redraw();
      },
      true,
    );
    // A stored profile's editor left without saving (back, Peruuta, any other page): its draft goes,
    // so the next visit starts from the saved profile. On the address, as this screen does not
    // render while another page is shown.
    window.addEventListener("hashchange", () => {
      if (this.editor?.key === -1 && !location.hash.startsWith("#/import/files/profile/")) this.editor = null;
      if (!location.hash.startsWith("#/import/classify")) this.lastSaved = null;
    });
    // Esc is Peruuta in the reading settings' editor (on the document: the focus may be anywhere);
    // not when a combo's open list took it, a dialog is open, or this screen is hidden
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || root.hidden || !this.editor?.ed.readingOpen) return;
      if (document.querySelector("dialog[open]")) return;
      this.cancelReading();
    });
    root.addEventListener("dragover", (e) => {
      if (!root.querySelector(".drop")) return;
      e.preventDefault();
      root.querySelector(".drop")?.classList.add("over");
    });
    root.addEventListener("dragleave", () => root.querySelector(".drop")?.classList.remove("over"));
    root.addEventListener("drop", (e) => {
      if (!root.querySelector(".drop")) return;
      e.preventDefault();
      void this.addFiles(Array.from(e.dataTransfer?.files ?? []));
    });
    bindCombos(root, {
      options: (name, el) => this.comboOptions(name, el),
      noun: (name) => t(name === "sub" ? "nounSub" : "nounMain"),
      picked: (name, el, value) => this.comboPicked(name, el, value),
    });
  }

  private get project() {
    return this.session.state.project!;
  }

  render(ctx: ShellContext, rest: string): void {
    this.ctx = ctx;
    if (!this.session.state.project) {
      this.root.innerHTML = "";
      return;
    }
    if (this.searchFor !== this.project) this.clearSearches();
    const editKey = ctx.step === "files" && rest.startsWith("edit/") ? Number(rest.slice(5)) : null;
    // "profile/<id>", or "profile/<id>/settings" when opened from Asetukset › Tiedostoprofiilit
    const profilePath = ctx.step === "files" && rest.startsWith("profile/") ? rest.slice(8).split("/") : null;
    let body: string;
    if (editKey !== null) body = this.editorView(editKey);
    else if (profilePath) body = this.storedProfileView(decodeURIComponent(profilePath[0] ?? ""), profilePath[1] === "settings");
    else if (ctx.step === "files") body = this.filesView();
    else if (ctx.step === "classify") body = this.classifyView();
    else body = this.fixesView();
    this.root.innerHTML = html`<div class="page-head">
        <div>
          <div class="eyebrow">${t("navGroupData")}</div>
          <h1>${t("navImport")}</h1>
        </div>
      </div>
      ${raw(stepper(ctx))}${raw(body)}`;
    this.showFiles();
    keepTableRoles(this.root);
    this.focusRuleOpener(ctx.step);
  }

  /**
   * Back from the rule editor: the focus returns to the button that opened it, or, when its line is
   * gone (the group left the waiting list), to the group now in its place (the last one; the search
   * field when none is left).
   */
  private focusRuleOpener(step: FlowStep): void {
    const opener = this.ruleFor;
    // the editor is still open over this page: it keeps the focus
    if (opener === null || step !== "classify" || this.rules.ruleOverlay) return;
    // a save draws this page a few times in a row (the project changed, the checked groups, the
    // drawer closed): each draw puts the focus back, then it is forgotten
    queueMicrotask(() => {
      if (!this.rules.ruleOverlay) this.ruleFor = null;
    });
    const table = opener.id ? "table.done-groups" : "table.waiting-groups";
    const line = [...this.root.querySelectorAll<HTMLElement>(`${table} tbody > tr`)].find(
      (r) => r.dataset.g === opener.key && (!opener.id || r.dataset.id === opener.id),
    );
    const own = line?.querySelector<HTMLElement>(`button[data-imp="${opener.act}"]`);
    if (own) return own.focus();
    const waiting = [...this.root.querySelectorAll<HTMLElement>('table.waiting-groups button[data-imp="ruleOpen"]')];
    const next =
      waiting.find((b) => b.dataset.g === opener.key) ??
      (opener.index >= 0 ? waiting[Math.min(opener.index, waiting.length - 1)] : waiting[0]);
    (next ?? this.root.querySelector<HTMLElement>("input[data-gq]"))?.focus();
  }

  /** After a change to the staged files: their derived data is computed again, then views redraw. */
  private rerender(): void {
    this.flow.touch();
  }

  /** Empties the searches and pages, for a project opened after them. */
  private clearSearches(): void {
    this.searchFor = this.project;
    this.search = "";
    this.limit = PAGE;
    this.fileQuery = "";
    this.fileFilter = "";
    this.groupQuery = "";
    this.groupLimit = PAGE;
    this.classifiedLimit = PAGE;
    this.showClassified = false;
    this.showOld = false;
    this.oldLimit = PAGE;
    this.lastSaved = null;
  }

  /** After a change to this view only (a filter, an open editor, a draft field): redraw, reuse the data. */
  private redraw(): void {
    this.flow.redraw();
  }

  // ---- Tiedostot

  private filesView(): string {
    const st = this.flow.staging;
    const open = st.openFiles();
    const ready = st.readyFiles();
    const imported = this.project.getSourceFiles();
    const profiles = new Map(this.project.getProfiles().map((p) => [p.id, p.name]));
    const { unreadable, readError, noProfile } = countOpenFiles(open);
    const todo =
      open.length > 0
        ? html`<div class="note warn todo">
            ${raw(icon("alert"))}
            <div>
              <b>${plural(open.length, "openTasksOne", "openTasks")}</b>
              ${raw(noProfile ? html`<div class="small">${plural(noProfile, "filesTodoOne", "filesTodo")}</div>` : "")}
              ${raw(readError ? html`<div class="small">${plural(readError, "filesReadErrorOne", "filesReadError")}</div>` : "")}
              ${raw(unreadable ? html`<div class="small">${plural(unreadable, "filesUnreadableOne", "filesUnreadable")}</div>` : "")}
            </div>
          </div>`
        : st.empty
          ? ""
          : html`<div class="note ok todo">
              ${raw(icon("check"))}
              <div>
                <b>${t("filesAllReady")}</b>
                <div class="small">${t("filesAllReadyBody")}</div>
              </div>
            </div>`;
    const status = (f: (typeof st.files)[number]) => {
      if (fileProblemText(f.bytes)) return html`<span class="pill err">${t("profileReadError")}</span>`;
      if (f.profileId === "") return html`<span class="pill warn">${t("profileMissing")}</span>`;
      if (f.error) return html`<span class="pill err" title="${f.error}">${t("profileReadError")}</span>`;
      return html`<span class="pill ok">${raw(icon("check"))}${t(f.recognised ? "profileRecognised" : "profileChosen")}</span>`;
    };
    const fq = this.fileQuery.trim().toLowerCase();
    // every row is in the table; the search only hides rows (see showFiles), so typing stays fast
    const find = (name: string, profileId: string) => `${name} ${profiles.get(profileId) ?? profileId}`.toLowerCase();
    const stagedRows = st.files
      .map((f) => {
        const needs = f.profileId === "" || f.error !== "";
        const extra = [f.problems.length > 0 ? plural(f.problems.length, "problemRowsOne", "problemRows") : ""].filter(Boolean);
        const problem = fileProblemText(f.bytes);
        return html`<tr class="${needs ? "needs" : ""}" data-find="${find(f.name, f.profileId)}" data-rank="-1">
          <td class="f-name">
            <span class="mono">${f.name}</span
            >${raw(extra.length ? html`<div class="small muted">${extra.join(" · ")}</div>` : "")}${raw(problem ? html`<div class="small bad-text">${problem}</div>` : "")}${raw(rowCutWarning(f.cut))}${raw(foreignCurrencyWarning(f.foreign))}
          </td>
          <td class="f-profile ${f.profileId ? "" : "muted"}">
            ${f.profileId ? (profiles.get(f.profileId) ?? f.profileId) : t("notRecognised")}
          </td>
          <td class="num f-rows ${f.profileId ? "" : "muted"}">
            ${raw(
              f.profileId && !f.error
                ? html`${plural(f.rows.length, "fileNewRowsOne", "fileNewRows", { n: formatCount(f.rows.length) })}${raw(
                    f.already > 0 ? html`<div class="small muted">${fmt("fileOldRows", { n: formatCount(f.already) })}</div>` : "",
                  )}${raw(f.overlap > 0 ? html`<div class="small muted">${fmt("fileDupRows", { n: formatCount(f.overlap) })}</div>` : "")}`
                : "",
            )}
          </td>
          <td class="f-status">${raw(status(f))}</td>
          <td class="num row-actions">
            <a class="btn sm ${needs ? "primary" : ""}" href="#/import/files/edit/${f.key}">${raw(icon("pencil"))}${t("edit")}</a>
            <button
              type="button"
              class="sm ghost"
              data-imp="removeFile"
              data-key="${f.key}"
              title="${t("removeFromImport")}"
              aria-label="${t("removeFromImport")}"
            >
              ${raw(icon("x"))}
            </button>
          </td>
        </tr>`;
      })
      .join("");
    const date = (iso: string) => formatDate(iso.slice(0, 10));
    const doneRows = [...imported]
      .reverse()
      .map(
        (f, i) =>
          html`<tr class="done" data-find="${find(f.name, f.profileId)}" data-rank="${i}">
            <td class="f-name"><span class="mono">${f.name}</span></td>
            <td class="f-profile">
              ${raw(profiles.has(f.profileId) ? html`<a href="#/import/files/profile/${encodeURIComponent(f.profileId)}" title="${t("editProfile")}">${profiles.get(f.profileId)}</a>` : "")}
            </td>
            <td class="num f-rows">${formatCount(f.rowCount)}</td>
            <td class="f-status"><span class="pill">${fmt("importedOn", { d: date(f.importedAt) })}</span></td>
            <td></td>
          </tr>`,
      )
      .join("");
    const nRows = ready.reduce((n, f) => n + f.rows.length, 0);
    const table =
      st.empty && imported.length === 0
        ? ""
        : html`<div class="section-label">${t("filesTitle")}</div>
            <section class="card flush">
              <div class="filters card-filters">
                <label class="search"
                  >${raw(icon("search"))}<input
                    type="search"
                    data-fq
                    value="${this.fileQuery}"
                    placeholder="${t("searchFilesPlaceholder")}"
                    aria-label="${t("searchFilesPlaceholder")}"
                /></label>
                <span class="small muted" data-fcount></span>
              </div>
              <div class="table-wrap">
                <table class="files">
                  <thead>
                    <tr>
                      <th>${t("colFile")}</th>
                      <th>${t("colProfile")}</th>
                      <th class="num">${t("colRows")}</th>
                      <th>${t("colStatus")}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${raw(stagedRows)}${raw(doneRows)}
                  </tbody>
                </table>
              </div>
              ${raw(st.empty ? "" : html`<div class="actions card-foot"><span class="small muted">${plural(ready.length, "filesReadyFootOne", "filesReadyFoot", { rows: plural(nRows, "nRowsOne", "nRows", { n: formatCount(nRows) }) })}</span></div>`)}
              ${raw(
                imported.length > RECENT_FILES
                  ? html`<div class="actions card-foot" data-fmore ${raw(fq ? "hidden" : "")}>
                      <span class="grow"></span>
                      <button type="button" class="sm" data-imp="allFiles">
                        ${this.allFiles ? t("filesShowRecent") : fmt("filesShowAll", { n: imported.length })}
                      </button>
                    </div>`
                  : "",
              )}
            </section>`;
    return html`${raw(todo)}
      <section class="drop compact">
        ${raw(icon("import"))}
        <div>
          <b>${t("dropTitle")}</b>
          <div class="muted small">${t(st.empty ? "filesIntroBody" : "dropBody")}</div>
        </div>
        <button type="button" class="primary" data-imp="choose">${t("chooseFiles")}</button>
      </section>
      ${raw(table)} ${raw(st.empty && imported.length === 0 ? "" : this.next("classify"))}`;
  }

  /** Shows the files that match the search; without one, the newest few (or all, when asked). */
  private showFiles(): void {
    const q = this.fileQuery.trim().toLowerCase();
    let n = 0;
    for (const tr of this.root.querySelectorAll<HTMLTableRowElement>("table.files tbody tr[data-find]")) {
      const show = q ? (tr.dataset.find ?? "").includes(q) : this.allFiles || Number(tr.dataset.rank) < RECENT_FILES;
      tr.hidden = !show;
      if (show) n++;
    }
    const count = this.root.querySelector("[data-fcount]");
    if (count) count.textContent = q ? fmt("filesMatching", { n }) : "";
    const more = this.root.querySelector<HTMLElement>("[data-fmore]");
    if (more) more.hidden = q !== "";
  }

  private next(to: FlowStep, back?: FlowStep): string {
    const counts = this.ctx!.counts;
    const here = this.ctx!.step;
    const b = back ? html`<a class="btn" href="#/import/${back}">${raw(icon("arrowL"))}${t("back")}</a>` : "";
    const n = counts[here];
    return html`<div class="actions flow-next import-bar">
      ${raw(b)}<span class="grow"></span>
      <a class="btn primary" href="#/import/${to}"
        >${fmt("nextStep", { step: t(STEP_LABEL[to]).toLowerCase() })}${raw(n > 0 ? html`<span class="badge">${plural(n, "openTasksOne", "openTasks")}</span>` : "")}</a
      >
    </div>`;
  }

  private async addFiles(files: File[]): Promise<void> {
    // a picture or a PDF never reaches the list: there it could only be removed again
    const refused = files.filter((f) => !isTableFileName(f.name)).map((f) => f.name);
    if (refused.length > 0) showToast(refused.join(", "), t("fileTypeNotSupported"), undefined, "warn");
    files = files.filter((f) => isTableFileName(f.name));
    if (files.length === 0) return;
    const loaded = await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    this.flow.staging.add(this.project, loaded);
    this.rerender();
  }

  // ---- Tiedostot > Muokkaa

  private editorView(key: number): string {
    const f = this.flow.staging.files.find((x) => x.key === key);
    if (!f) return html`<p class="muted">${t("fileGone")} <a href="#/import/files">${t("backToFiles")}</a></p>`;
    if (this.editor?.key !== key) {
      this.editor = { key, ed: new ProfileEditor(this.project, f.name, f.bytes, f.profileId) };
    }
    // the file's own profile is named only while the list shows it
    const pill = fileProblemText(f.bytes)
      ? html`<span class="pill err">${t("profileReadError")}</span>`
      : f.profileId === ""
        ? html`<span class="pill warn">${t("profileMissing")}</span>`
        : f.profileId === this.editor.ed.choice
          ? html`<span class="pill ok">${raw(icon("check"))}${t(f.recognised ? "profileRecognised" : "profileChosen")}</span>`
          : "";
    const p = this.project;
    return this.editor.ed.render(p.getSettings().defaultOwner, pill);
  }

  /** Where the stored profile's editor goes back to, and after saving: where it was opened from. */
  private profileBack = { href: "#/import/files", label: "" };

  /**
   * Editor for a stored file profile, shown with the latest file it read. Opened from Asetukset ›
   * Tiedostoprofiilit or from a profile's name in Tuonti › Tiedostot; it goes back where it came from.
   */
  private storedProfileView(id: string, fromSettings: boolean): string {
    this.profileBack = fromSettings
      ? { href: "#/settings/profiles", label: t("backToProfiles") }
      : { href: "#/import/files", label: t("backToFiles") };
    const p = this.project;
    const file = p
      .getSourceFiles()
      .filter((f) => f.profileId === id)
      .pop();
    const bytes = file ? p.getSourceFileBytes(file.id) : null;
    // with no imported file the editor has the name, the file name pattern and the account name only
    if (this.editor?.profileId !== id)
      this.editor = { key: -1, profileId: id, ed: new ProfileEditor(p, bytes ? file!.name : "", bytes ?? new Uint8Array(), id, true) };
    return this.editor.ed.render(p.getSettings().defaultOwner, html`<span class="pill">${t("storedProfile")}</span>`, this.profileBack);
  }

  /** The reading settings' editor closed: its Muokkaa button gets the focus back. */
  private focusReadingOpener(): void {
    this.root.querySelector<HTMLElement>('.reading-panel [data-imp="readingOpen"]')?.focus();
  }

  /** Peruuta in the reading settings' editor: as in Asetukset, it asks first when something was changed. */
  private cancelReading(): void {
    const ed = this.editor?.ed;
    if (!ed) return;
    const undo = () => {
      ed.cancelReading();
      this.redraw();
      this.focusReadingOpener();
    };
    if (!ed.readingChanged()) return undo();
    void ask(t("confirmDiscardItem"), { danger: true, ok: t("discardShort") }).then((yes) => {
      if (yes) undo();
    });
  }

  private saveEditor(button: HTMLButtonElement): void {
    const e = this.editor;
    if (!e || e.ed.problem()) return;
    const wrong = e.ed.fieldProblem();
    if (wrong) {
      // the message is at the field, at the top of the page
      const input = this.root.querySelector<HTMLInputElement>(`input[data-pf="${wrong.field}"]`);
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
      return;
    }
    runBusy(button, () => this.storeProfile(e));
  }

  private storeProfile(e: NonNullable<ImportScreen["editor"]>): void {
    if (e.key === -1) {
      const profile = structuredClone(e.ed.draft);
      if (profile.id !== e.profileId) profile.id = e.profileId!;
      let res: ReturnType<typeof updateProfile> | undefined;
      this.session.change((proj) => {
        res = updateProfile(proj, profile);
      });
      this.editor = null;
      if (res)
        showToast(
          t("profileSavedTitle"),
          [
            res.reread > 0 ? fmt("profileReread", { n: res.reread }) : "",
            res.orphanedFixes > 0 ? fmt("orphanedFixes", { n: res.orphanedFixes }) : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
      // back where the editor was opened from
      location.hash = this.profileBack.href;
      return;
    }
    this.session.change((proj) => this.flow.staging.useProfile(proj, e.key, structuredClone(e.ed.draft)));
    this.editor = null;
    location.hash = "#/import/files";
    this.rerender();
  }

  // ---- Luokittelu

  private classifyView(): string {
    const data = this.flow.data();
    // in the order first shown: a group that loses rows to a rule keeps its place
    const groups = this.flow.ordered(data.groups);
    // every group has a rule now: a search left from before would only hide the next import's groups
    if (groups.length === 0) {
      this.groupQuery = "";
      this.groupLimit = PAGE;
    }
    const rows = groups.reduce((n, g) => n + g.rows.length, 0);
    // files not read yet (no file profile, or an error): their rows are not on this list yet
    const unread = this.ctx!.counts.files;
    const filesLink = html`<a href="#/import/files">${t(STEP_LABEL.files)}</a>`;
    const unreadBody = raw(fmt(unread === 1 ? "filesUnreadBodyOne" : "filesUnreadBody", { link: filesLink }));
    // what the files hold, in one sentence whose numbers add up: new rows, rows the project has, broken rows
    const staged = this.flow.stagedCounts();
    const total = staged.fresh + staged.already + staged.overlap + staged.unreadable;
    const parts = [
      staged.fresh ? plural(staged.fresh, "classifyPartNewOne", "classifyPartNew", { n: formatCount(staged.fresh) }) : "",
      staged.already ? plural(staged.already, "classifyPartOldOne", "classifyPartOld", { n: formatCount(staged.already) }) : "",
      staged.overlap ? plural(staged.overlap, "classifyPartDupOne", "classifyPartDup", { n: formatCount(staged.overlap) }) : "",
      staged.unreadable ? plural(staged.unreadable, "classifyPartBadOne", "classifyPartBad", { n: formatCount(staged.unreadable) }) : "",
    ].filter(Boolean);
    const listed = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} ${t("classifyAnd")} ${parts[parts.length - 1]}` : (parts[0] ?? "");
    const sumKey = total === 1 ? "classifySumOne" : staged.files > 1 ? "classifySumFiles" : "classifySumFile";
    const sum = html`<div class="small">${fmt(sumKey, { n: formatCount(total), parts: listed })}</div>`;
    // a new row whose date or amount does not read is no "classified" row: Tarkistukset shows it and how to correct it
    const unreadable =
      staged.unreadable > 0
        ? html`<div class="small">
            ${raw(
              fmt(staged.unreadable === 1 ? "classifyBadOne" : "classifyBad", {
                next: html`<a href="#/import/fixes">${t(STEP_LABEL.fixes)}</a>`,
              }),
            )}
          </div>`
        : "";
    // one status callout per step: the groups to do, with the unread files as its second line
    const todo =
      groups.length > 0
        ? html`<div class="note warn todo">
            ${raw(icon("alert"))}
            <div>
              <b>${plural(groups.length, "openTasksOne", "openTasks")}</b>
              <div class="small">${fmt("classifyTodo", { rows: rowsInGroups(rows, groups.length) })}</div>
              ${raw(unread > 0 ? html`<div class="small">${plural(unread, "filesUnreadOne", "filesUnread")}. ${unreadBody}</div>` : "")}
              ${raw(unreadable)}
            </div>
          </div>`
        : unread > 0
          ? html`<div class="note warn todo">
              ${raw(icon("alert"))}
              <div>
                <b>${plural(unread, "filesUnreadOne", "filesUnread")}</b>
                <div class="small">${unreadBody}</div>
              </div>
            </div>`
          : staged.fresh + staged.unreadable + staged.already + staged.overlap === 0
            ? html`<div class="note todo">
                ${raw(icon("info"))}
                <div>
                  <b>${t("classifyNothing")}</b>
                  <div class="small">${raw(fmt("classifyNothingBody", { link: filesLink }))}</div>
                </div>
              </div>`
            : staged.fresh === 0
              ? html`<div class="note todo">
                  ${raw(icon("info"))}
                  <div>
                    <b>${t("classifyNoNew")}</b>
                    ${raw(sum)} ${raw(unreadable)}
                  </div>
                </div>`
              : html`<div class="note ok todo">
                  ${raw(icon("check"))}
                  <div>
                    <b>${t("classifyDone")}</b>
                    ${raw(sum)} ${raw(unreadable)}
                  </div>
                </div>`;
    // the explainer is a disclosure, as Reserved names in Settings: the status callout leads
    const info = html`<details class="explain">
      <summary>${t("classifyInfoTitle")}</summary>
      <p class="small muted">${raw(fmt("classifyInfoBody", { link: html`<a href="#/settings/rules">${t("settingsLinkWord")}</a>` }))}</p>
    </details>`;
    const { shown, matching } = visibleGroups(groups, this.groupQuery, this.groupLimit);
    const body = shown
      .map(
        (g) =>
          html`<tr data-g="${g.key}">
            ${raw(this.groupCells(g))}
            <td class="num">
              <button type="button" class="sm primary" data-imp="ruleOpen" data-g="${g.key}">${t("createRule")}</button>
            </td>
          </tr>`,
      )
      .join("");
    const table = groups.length
      ? html`<section class="card flush">
          <div class="filters card-filters">
            <label class="search"
              >${raw(icon("search"))}<input
                type="search"
                data-gq
                value="${this.groupQuery}"
                placeholder="${t("searchRowsPlaceholder")}"
                aria-label="${t("searchRowsPlaceholder")}"
            /></label>
          </div>
          <div class="table-wrap">
            <table class="groups waiting-groups">
              ${raw(this.groupHead())}
              <tbody>
                ${raw(
                  body ||
                    html`<tr>
                      <td colspan="7" class="muted">${t("noGroupsFound")}</td>
                    </tr>`,
                )}
              </tbody>
            </table>
          </div>
          ${raw(showMoreFoot(shown.length, matching, "showingGroups", ["imp", "moreGroups"]))}
        </section>`
      : "";
    const lists = this.flow.classifiedLines(groups);
    // the new rows first, open while they are few and nothing waits; the rows the project already has after them, closed
    const classified = this.classifiedCard(lists.lines) + this.oldCard(lists);
    return html`${raw(todo)}${raw(info)}${raw(classified)}${raw(table)}${raw(this.next("fixes", "files"))}`;
  }

  /** The head of a Luokittelu groups table; the classified lists have a column for the class. */
  private groupHead(classified = false): string {
    // a classified list is narrower, so it fits its card: the details go under the description, the first date is left out
    if (classified)
      return html`<thead>
        <tr>
          <th>${t("colDescription")} · ${t("colInfo")}</th>
          <th>${t("colAccount")}</th>
          <th class="num">${t("colRows")}</th>
          <th class="num">${t("colTotal")}</th>
          <th>${t("colClassification")}</th>
          <th></th>
        </tr>
      </thead>`;
    return html`<thead>
      <tr>
        <th>${t("colDescription")}</th>
        <th>${t("colInfo")}</th>
        <th>${t("colAccount")}</th>
        <th class="num">${t("colRows")}</th>
        <th class="num">${t("colTotal")}</th>
        <th>${t("colFirst")}</th>
        <th></th>
      </tr>
    </thead>`;
  }

  /** A group's cells before its buttons in the waiting table. */
  private groupCells(g: RowGroup): string {
    return html`<td>${g.description || t("unnamed")}</td>
      <td class="muted">${g.info}</td>
      <td>${g.account}</td>
      <td class="num">${formatCount(g.rows.length)}</td>
      <td class="num">${formatMoney(g.total)}</td>
      <td>${formatDate(g.first)}</td>`;
  }

  /** A group's cells before its class and buttons in a classified list (see groupHead). */
  private doneCells(g: RowGroup): string {
    return html`<td class="done-what">
        ${g.description || t("unnamed")}${raw(g.info ? html`<div class="small muted">${g.info}</div>` : "")}
      </td>
      <td>${g.account}</td>
      <td class="num">${formatCount(g.rows.length)}</td>
      <td class="num">${formatMoney(g.total)}</td>`;
  }

  /**
   * The new rows that a rule decides: a summary line on top of the waiting list, its groups shown on request.
   */
  private classifiedCard(lines: ClassifiedLine[]): string {
    if (lines.length === 0) return "";
    const s = this.lastSaved;
    const last = s ? html`<span class="small">${fmt("ruleSavedNote", { id: s.id, rows: rowsInGroups(s.rows, s.groups) })}</span>` : "";
    return this.linesCard(lines, {
      attr: "data-classified",
      title: "classifiedTitle",
      open: this.showClassified,
      limit: this.classifiedLimit,
      more: "moreClassified",
      table: "done-groups",
      beside: last,
      note: "",
    });
  }

  /** The rows of the files that the project already has: closed until asked, with a line for the rows no rule decides. */
  private oldCard({ oldLines, already: a }: ClassifiedLists): string {
    if (oldLines.length === 0) return "";
    // where the rows that are not in the list went, so the numbers add up with the callout above
    const notes = [
      a.fixed ? plural(a.fixed, "classifiedAlsoFixedOne", "classifiedAlsoFixed", { n: formatCount(a.fixed) }) : "",
      a.out ? plural(a.out, "classifiedAlsoOutOne", "classifiedAlsoOut", { n: formatCount(a.out) }) : "",
      a.other ? plural(a.other, "classifiedAlsoOtherOne", "classifiedAlsoOther", { n: formatCount(a.other) }) : "",
    ].filter(Boolean);
    return this.linesCard(oldLines, {
      attr: "data-classified-old",
      title: "classifiedOldTitle",
      open: this.showOld,
      limit: this.oldLimit,
      more: "moreOld",
      table: "old-groups",
      beside: "",
      note: notes.join(" "),
    });
  }

  /** A closable card of classified lines: one line per group and rule, with the rule's buttons. */
  private linesCard(
    lines: ClassifiedLine[],
    o: {
      attr: "data-classified" | "data-classified-old";
      title: "classifiedTitle" | "classifiedOldTitle";
      open: boolean;
      limit: number;
      more: "moreClassified" | "moreOld";
      table: "done-groups" | "old-groups";
      beside: string;
      note: string;
    },
  ): string {
    const rows = lines.reduce((n, l) => n + l.group.rows.length, 0);
    const groups = new Set(lines.map((l) => l.group.key)).size;
    // its own line under the title: beside it, it was squeezed to a column of words on a phone
    const note =
      o.note && o.open
        ? html`<div class="note small">
            ${raw(icon("info"))}
            <div>${o.note}</div>
          </div>`
        : "";
    const body = lines
      .slice(0, o.limit)
      .map(({ group: g, rule: r }) => {
        const cls = [r.class, r.category, r.subCategory].filter(Boolean).join(" › ");
        return html`<tr class="done" data-g="${g.key}" data-id="${r.id}">
          ${raw(this.doneCells(g))}
          <td class="small done-class">${cls}</td>
          <td class="num">
            <div class="done-cell">
              <span class="done-acts">
                <button
                  type="button"
                  class="sm"
                  data-imp="ruleEdit"
                  data-g="${g.key}"
                  data-id="${r.id}"
                  aria-label="${fmt("editRuleAria", { id: r.id })}"
                >
                  ${raw(icon("pencil"))}${fmt("groupDoneBy", { id: r.id })}
                </button>
                <button type="button" class="sm" data-imp="ruleOpen" data-g="${g.key}" data-id="${r.id}">${t("newRule")}</button>
              </span>
            </div>
          </td>
        </tr>`;
      })
      .join("");
    // the table is drawn only while open: 100 000 rows can make thousands of lines
    const table = o.open
      ? html`<div class="table-wrap">
            <table class="groups done-groups ${o.table === "old-groups" ? "old-groups" : "new-groups"}">
              ${raw(this.groupHead(true))}
              <tbody>
                ${raw(body)}
              </tbody>
            </table>
          </div>
          ${raw(showMoreFoot(Math.min(o.limit, lines.length), lines.length, "showingGroups", ["imp", o.more]))}`
      : "";
    return html`<details class="card task ok classified-card" ${raw(o.attr)} ${raw(o.open ? "open" : "")}>
      <summary>
        ${raw(icon("check"))}<span class="title">${fmt(o.title, { rows: rowsInGroups(rows, groups) })}</span>${raw(o.beside)}
      </summary>
      ${raw(note)}${raw(table)}
    </details>`;
  }

  /**
   * Luo luokittelusääntö (or Uusi sääntö on a classified line): the one rule editor of Asetukset (its
   * drawer) opens over this page with a new rule drafted from the group.
   */
  private openRule(key: string, ruleId = ""): void {
    const before = this.flow.ordered(this.flow.data().groups);
    const lists = ruleId ? this.flow.classifiedLines(before) : null;
    const done = [...(lists?.lines ?? []), ...(lists?.oldLines ?? [])].find((l) => l.group.key === key && l.rule.id === ruleId)?.group;
    const g = done ?? before.find((x) => x.key === key);
    if (!g) return;
    this.ruleFor = { key, id: ruleId, act: "ruleOpen", index: before.indexOf(g) };
    const info = g.infoShared ? g.info : "";
    // every staged row once (they are not in the project yet), so the editor counts what the rule would hit;
    // the waiting groups, so it says how many the rule leaves; the drawer opens over this page
    this.rules.startRule(
      // the sign comes from the rows: a total of 0 (purchase and refund) or mixed signs must not lose rows
      { account: "", description: g.description, info, amount: g.total, amountMatch: amountMatchOf(g.rows.map((r) => r.fields.amount)) },
      location.hash,
      this.flow.staging.stagedRows(),
      {
        waiting: before,
        overlay: true,
        onSaved: (rule) => this.ruleSaved(rule, before),
      },
    );
    this.flow.redraw();
  }

  /** Muokkaa sääntöä on a classified line: the rule that decides it opens in the same drawer, over this page. */
  private editRule(key: string, id: string): void {
    const before = this.flow.data().groups;
    this.ruleFor = { key, id, act: "ruleEdit", index: -1 };
    this.rules.editRule(id, location.hash, this.flow.staging.stagedRows(), {
      waiting: before,
      overlay: true,
      onSaved: (rule) => this.ruleSaved(rule, before),
    });
    this.flow.redraw();
  }

  /** A rule from here was saved: the rows it took off the waiting list are listed as classified, with a note on what it did. */
  private ruleSaved(rule: Rule, before: RowGroup[]): void {
    const { rows, groups } = this.flow.markClassified(before);
    // an edit that took nothing more off the list needs no note
    this.lastSaved = rows > 0 ? { id: rule.id, rows, groups } : null;
    this.flow.redraw();
  }

  // ---- category suggestions for the combos

  /** From the category list: the categories of the form's class, the subcategories of its category. */
  private comboOptions(name: string, el: HTMLElement): (string | ComboOption)[] {
    const form = el.closest<HTMLElement>("[data-fix-form], .split-part");
    const cls = form?.querySelector<HTMLSelectElement>("[data-rule-class]")?.value ?? "";
    const main = form?.querySelector<HTMLInputElement>('[data-combo="main"] input')?.value ?? "";
    const list = listOrMigration(this.project, RESERVED_PATHS);
    return name === "main" ? categoryOptions(list, "category", cls) : categoryOptions(list, "subCategory", cls, main);
  }

  private comboPicked(name: string, el: HTMLElement, value: string): void {
    const form = el.closest<HTMLElement>("[data-fix-form], .split-part");
    if (!form) return;
    if (name === "main") {
      const sub = form.querySelector<HTMLInputElement>('[data-combo="sub"] input');
      if (sub) {
        sub.disabled = value === "";
        sub.placeholder = value ? t("searchOrAdd") : t("chooseMainFirst");
      }
    }
    if (form.matches(".split-part")) {
      const i = Number(form.dataset.part);
      const part = this.parts[i];
      if (part) {
        if (name === "main") part.category = value;
        else part.subCategory = value;
      }
    }
  }

  // ---- Korjaukset

  private fixesView(): string {
    const data = this.flow.data();
    const review = data.review!;
    const st = this.flow.staging;
    const stagedLate = this.flow.lateDecided ? [] : data.preview.late;
    const lateRows = [...stagedLate, ...review.late];
    const tasks: string[] = [];
    if (lateRows.length)
      tasks.push(
        html`<li>${raw(fmt("taskLate", { link: html`<a href="#late">${plural(lateRows.length, "nRowsOne", "nRows")}</a>` }))}</li>`,
      );
    if (review.failedFixes.length)
      tasks.push(
        html`<li>
          ${raw(fmt("taskOrphans", { link: html`<a href="#orphans">${plural(review.failedFixes.length, "nFixesOne", "nFixes")}</a>` }))}
        </li>`,
      );
    if (review.duplicateGroups.length)
      tasks.push(
        html`<li>
          ${raw(fmt("taskDuplicates", { link: html`<a href="#dups">${plural(review.duplicateGroups.length, "nGroupsOne", "nGroups")}</a>` }))}
        </li>`,
      );
    const unreadable = review.invalid.length + st.unreadableRows().length;
    if (unreadable)
      tasks.push(
        html`<li>
          ${raw(fmt("taskInvalid", { link: html`<a href="#invalid">${plural(unreadable, "problemRowsOne", "problemRows")}</a>` }))}
        </li>`,
      );
    const waiting = st.openFiles().length;
    if (waiting)
      tasks.unshift(
        html`<li>${raw(fmt("taskOpenFiles", { link: html`<a href="#/import/files">${plural(waiting, "nFilesOne", "nFiles")}</a>` }))}</li>`,
      );
    const uncategorised = data.preview.uncategorized.length;
    if (uncategorised && !st.empty)
      tasks.push(
        html`<li>
          ${raw(
            fmt(uncategorised === 1 ? "taskUncategorisedOne" : "taskUncategorised", {
              link: html`<a href="#/import/classify">${plural(uncategorised, "nRowsOne", "nRows")}</a>`,
            }),
          )}
        </li>`,
      );
    // approving is a step only when there is a row to import
    const toImport = data.preview.rows.length > 0;
    if (toImport) tasks.push(html`<li>${raw(fmt("taskApprove", { b: html`<b>${t("importRows")}</b>` }))}</li>`);
    const count = this.ctx!.counts.fixes + waiting + (toImport ? 1 : 0);
    const todo = tasks.length
      ? html`<div class="note warn todo">
          ${raw(icon("alert"))}
          <div>
            <b>${plural(count, "openTasksBeforeOne", "openTasksBefore")}</b>
            <ol class="todo-list small">
              ${raw(tasks.join(""))}
            </ol>
          </div>
        </div>`
      : html`<div class="note ok todo">
          ${raw(icon("check"))}
          <div>
            <b>${t("fixesNothing")}</b>
            <div class="small">${t("fixesNothingBody")}</div>
          </div>
        </div>`;
    const info = html`<details class="explain">
      <summary>${t("checksInfoTitle")}</summary>
      <div>
        <ul class="muted small checks-list">
          <li><b>${t("dupTitle")}:</b> ${t("checksDup")}</li>
          <li>
            <b>${t("checksFixesLabel")}:</b>
            ${raw(fmt("checksFixes", { link: html`<a href="#/settings/fixes">${t("settingsLinkWord")}</a>` }))}
          </li>
          <li><b>${t("invalidTitle")}:</b> ${t("checksInvalid")}</li>
          <li><b>${t("lateTitle")}:</b> ${t("checksLate")}</li>
          <li><b>${t("ownerTitle")}:</b> ${t("checksOwner")}</li>
        </ul>
        <div class="muted small">${t("checksApprove")}</div>
      </div>
    </details>`;

    const sections = [
      ownerSection(this.project, this.flow.staging),
      dupSection(this.project, review.duplicateGroups),
      orphanSection(review.failedFixes),
      invalidSection(this.project, st, review.invalid),
      lateSection(this.project, this.flow.staging, stagedLate, review.late, [...data.preview.rows, ...review.lateLedger]),
    ].join("");
    const preview = st.empty ? "" : this.previewSection();
    const nAdd = data.preview.rows.length
      ? new Set(data.preview.rows.map((r) => r.txId)).size -
        data.preview.duplicates.filter((d) => !st.keepDuplicates.has(d.newRow.txId)).length
      : 0;
    const dupOut = data.preview.duplicates.filter((d) => !st.keepDuplicates.has(d.newRow.txId)).length;
    const bar = st.empty
      ? html`<div class="actions flow-next import-bar">
          <a class="btn" href="#/import/classify">${raw(icon("arrowL"))}${t("back")}</a><span class="grow"></span>
          <span class="small muted">${t("nothingStaged")}</span><a class="btn primary" href="#/overview">${t("toOverview")}</a>
        </div>`
      : html`<div class="actions flow-next import-bar">
          <a class="btn" href="#/import/classify">${raw(icon("arrowL"))}${t("back")}</a><span class="grow"></span>
          <span class="small muted"
            >${nAdd > 0 || dupOut > 0 ? `${plural(nAdd, "importSumRowsOne", "importSumRows", { n: formatCount(nAdd) })} · ${plural(dupOut, "importSumDupsOne", "importSumDups")}` : t("nothingStaged")}</span
          >
          <button type="button" class="primary" data-imp="commit" ${raw(nAdd > 0 ? "" : "disabled")}>
            ${raw(icon("check"))}${fmt("importRowsN", { n: formatCount(nAdd) })}
          </button>
        </div>`;
    return html`${raw(todo)}${raw(info)}${raw(sections)}${raw(preview)}${raw(bar)}`;
  }

  private previewSection(): string {
    const data = this.flow.data();
    const st = this.flow.staging;
    const dupIds = new Set(data.preview.duplicates.map((d) => d.newRow.txId));
    const lateIds = new Set(data.preview.late.map((r) => r.txId));
    const fixIds = new Map(st.fixes.map((f) => [f.txId, f]));
    const fileOf = new Map(st.stagedRows().map((r) => [r.txId, r.sourceFile]));
    // one line per transaction: the first ledger row, with the transaction's total amount
    const byTx = new Map<string, LedgerRow[]>();
    for (const r of data.preview.rows) {
      const list = byTx.get(r.txId) ?? [];
      list.push(r);
      byTx.set(r.txId, list);
    }
    let txs = [...byTx.entries()];
    if (this.search.trim()) txs = txs.filter(([, rs]) => matchesSearch(rs[0]!, this.search));
    if (this.fileFilter) txs = txs.filter(([id]) => fileOf.get(id) === this.fileFilter);
    if (this.quick === "fixed") txs = txs.filter(([id]) => fixIds.has(id));
    if (this.quick === "dup") txs = txs.filter(([id]) => dupIds.has(id));
    if (this.quick === "late") txs = txs.filter(([id]) => lateIds.has(id));
    txs.sort((a, b) => b[1][0]!.date.localeCompare(a[1][0]!.date));
    const counts = { all: byTx.size, fixed: [...byTx.keys()].filter((id) => fixIds.has(id)).length, dup: dupIds.size, late: lateIds.size };
    const seg = (["all", "fixed", "dup", "late"] as Quick[])
      .map(
        (k) =>
          html`<button type="button" class="${this.quick === k ? "on" : ""}" data-quick="${k}">
            ${t(QUICK_LABEL[k])} <span class="count">${counts[k]}</span>
          </button>`,
      )
      .join("");
    const files = [...new Set(fileOf.values())];
    const body = txs
      .slice(0, this.limit)
      .map(([id, rs]) => this.previewRow(id, rs, fixIds.get(id), dupIds.has(id)))
      .join("");
    return html`<div class="section-label">${t("previewRowsTitle")}</div>
      <section class="card flush">
        <div class="preview-head"><div class="small muted">${t("previewRowsHint")}</div></div>
        <div class="filters fix-filters">
          <label class="search"
            >${raw(icon("search"))}<input
              data-pq
              value="${this.search}"
              placeholder="${t("searchRowsPlaceholder")}"
              aria-label="${t("searchRowsPlaceholder")}"
          /></label>
          <select data-pfile aria-label="${t("colFile")}">
            <option value="">${t("allFiles")}</option>
            ${raw(files.map((f) => option(f, f, f === this.fileFilter)).join(""))}
          </select>
          <div class="seg sm">${raw(seg)}</div>
        </div>
        <div class="table-wrap">
          <table class="fix-table">
            <thead>
              <tr>
                <th>${t("colDate")}</th>
                <th>${t("colDescription")}</th>
                <th>${t("colInfo")}</th>
                <th>${t("colAccount")}</th>
                <th class="num">${t("colAmount")}</th>
                <th>${t("colClassification")}</th>
                <th>${t("colSource")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${raw(
                body ||
                  html`<tr>
                    <td colspan="8" class="muted">${t("noRowsFound")}</td>
                  </tr>`,
              )}
            </tbody>
          </table>
        </div>
        ${raw(showMoreFoot(Math.min(this.limit, txs.length), txs.length, "showingNofM", ["imp", "moreRows"]))}
      </section>`;
  }

  private previewRow(txId: string, rs: LedgerRow[], fix: Fix | undefined, dup: boolean): string {
    const r = rs[0]!;
    const st = this.flow.staging;
    const amount = rs[0]!.amountOriginal;
    const label = (x: { class: string; category: string; subCategory: string }) => classification(x.class, x.category, x.subCategory);
    const cls = fix?.parts
      ? rs.map((x) => html`<div>${raw(label(x))} <span class="muted small">${formatMoney(x.amount)}</span></div>`).join("")
      : label(r);
    let source: string;
    let acts: string;
    if (dup) {
      source = html`<span class="pill warn">${t("duplicatePill")}</span>`;
      acts = html`<label class="small check"
        ><input type="checkbox" data-keepdup="${txId}" ${raw(st.keepDuplicates.has(txId) ? "checked" : "")} /> ${t("importAnyway")}</label
      >`;
    } else if (fix) {
      source = html`<span class="pill accent">${t("fixPill")}</span>`;
      acts = html`<button type="button" class="sm ghost" data-imp="unfix" data-tx="${txId}">${t("removeFix")}</button>`;
    } else {
      source = html`<span class="small muted">${r.ruleId ? fmt("ruleShortN", { id: r.ruleId }) : "-"}</span>`;
      acts = html`<button type="button" class="sm" data-imp="fixOpen" data-tx="${txId}">${t("fixRow")}</button
        ><button type="button" class="sm ghost" data-imp="splitOpen" data-tx="${txId}">${t("splitRow")}</button>`;
    }
    const open = this.fixFor?.txId === txId;
    const editor = open
      ? html`<tr class="${this.fixFor!.mode === "split" ? "split-editor" : "exception-editor"}">
          <td colspan="8">${raw(this.fixFor!.mode === "split" ? this.splitForm(r) : this.fixForm(r))}</td>
        </tr>`
      : "";
    return (
      html`<tr class="${fix ? "fixed" : ""} ${dup ? "dup" : ""}">
        <td class="num c-date">${formatDate(r.date)}</td>
        <td>${r.description}</td>
        <td class="muted">${r.info}</td>
        <td>${r.account}</td>
        <td class="num">${formatMoney(amount)}</td>
        <td>${raw(cls)}</td>
        <td>${raw(source)}</td>
        <td class="num row-actions">${raw(acts)}</td>
      </tr>` + editor
    );
  }

  private fixForm(r: LedgerRow): string {
    return html`<div class="rule-form exception-row" data-fix-form>
      <div class="field">
        ${t("rowLabel")}
        <div class="small muted ex-what">
          ${formatDate(r.date)} · ${r.description} · ${formatMoney(r.amountOriginal)}<br />${fmt("byRule", { what: [r.class, r.category, r.subCategory].filter(Boolean).join(" › ") || t("uncategorised") })}
        </div>
      </div>
      <label class="field"
        >${t("fieldClass")}<select data-rule-class data-fixf="class">
          ${raw(CLASSES.map((c) => option(c, t(CLASS_LABEL[c]!), (r.class || "menot") === c)).join(""))}
        </select></label
      >
      <div class="field">
        ${t("fieldCategory")}${raw(combo("main", r.category, { placeholder: t("searchOrAdd"), label: t("fieldCategory") }))}
      </div>
      <div class="field">
        ${t("fieldSubCategory")}${raw(combo("sub", r.subCategory, { placeholder: t("searchOrAdd"), label: t("fieldSubCategory") }))}
      </div>
      <span></span>
      <div class="actions rule-actions">
        <button type="button" class="sm ghost" data-imp="fixCancel">${t("cancel")}</button
        ><button type="button" class="sm primary" data-imp="fixSave" data-tx="${r.txId}">${t("saveFix")}</button>
      </div>
    </div>`;
  }

  private splitForm(r: LedgerRow): string {
    const ms = members(this.project);
    const total = r.amountOriginal;
    const sum = this.parts.reduce((a, p) => a + p.amount, 0);
    const left = Math.round((total - sum) * 100) / 100;
    const parts = this.parts
      .map(
        (p, i) =>
          html`<div class="rule-form split-part" data-part="${i}">
            <label class="field"
              ><span class="part-label ${i === 0 ? "" : "repeat"}">${t("colAmount")}</span
              ><input
                class="num"
                data-partf="amount"
                data-i="${i}"
                value="${formatInput(p.amount, 2)}"
                inputmode="decimal"
                aria-label="${t("colAmount")}"
            /></label>
            <label class="field"
              ><span class="part-label ${i === 0 ? "" : "repeat"}">${t("fieldClass")}</span
              ><select data-rule-class data-partf="class" data-i="${i}" aria-label="${t("fieldClass")}">
                ${raw(CLASSES.map((c) => option(c, t(CLASS_LABEL[c]!), p.class === c)).join(""))}
              </select></label
            >
            <div class="field">
              <span class="part-label ${i === 0 ? "" : "repeat"}">${t("fieldCategory")}</span
              >${raw(combo("main", p.category, { placeholder: t("searchOrAdd"), label: t("fieldCategory") }))}
            </div>
            <div class="field">
              <span class="part-label ${i === 0 ? "" : "repeat"}">${t("fieldSubCategory")}</span
              >${raw(combo("sub", p.subCategory, { placeholder: t("searchOrAdd"), label: t("fieldSubCategory") }))}
            </div>
            <label class="field"
              ><span class="part-label ${i === 0 ? "" : "repeat"}">${t("memberLabel")}</span
              ><select data-partf="owner" data-i="${i}" aria-label="${t("memberLabel")}">
                ${raw(option("", t("asAccount"), !p.owner) + ms.map((m) => option(m, m, p.owner === m)).join(""))}
              </select></label
            >
            <button
              type="button"
              class="sm ghost icon-only"
              data-imp="partDel"
              data-i="${i}"
              title="${t("removePart")}"
              aria-label="${t("removePart")}"
              ${raw(this.parts.length <= 2 ? "disabled" : "")}
            >
              ${raw(icon("x"))}
            </button>
          </div>`,
      )
      .join("");
    const ok = Math.abs(left) < 0.005;
    return html`<div class="split-head">
        <b>${t("splitTitle")}</b><span class="small muted">${formatDate(r.date)} · ${r.description} · ${formatMoney(total)}</span>
      </div>
      ${raw(parts)}
      <div class="split-foot">
        <button type="button" class="sm ghost" data-imp="partAdd">${raw(icon("plus"))}${t("addPart")}</button>
        <span class="pill ${ok ? "ok" : "warn"}"
          >${raw(icon(ok ? "check" : "alert"))}${fmt("partsTotal", { s: formatMoney(sum), l: formatMoney(left) })}</span
        ><span class="grow"></span> <button type="button" class="sm ghost" data-imp="fixCancel">${t("cancel")}</button
        ><button type="button" class="sm primary" data-imp="splitSave" data-tx="${r.txId}" ${raw(ok ? "" : "disabled")}>
          ${t("saveSplit")}
        </button>
      </div>`;
  }

  private stagedRow(txId: string): LedgerRow | undefined {
    return this.flow.data().preview.rows.find((r) => r.txId === txId);
  }

  private commit(): void {
    const st = this.flow.staging;
    // nothing to import: the button is disabled; this guards a click that still gets here
    const d = this.flow.data().preview;
    if (
      d.rows.length === 0 ||
      d.duplicates.filter((x) => !st.keepDuplicates.has(x.newRow.txId)).length >= new Set(d.rows.map((r) => r.txId)).size
    )
      return;
    let res: ReturnType<typeof st.commit> | undefined;
    this.session.change((p) => {
      res = st.commit(p);
    });
    if (!res) return;
    this.flow.lateDecided = false;
    // the imported rows are the project's now: the next import starts its Luokittelu list afresh
    this.flow.clearClassified();
    this.lastSaved = null;
    this.classifiedLimit = PAGE;
    this.flow.touch();
    const r = res;
    showToast(
      plural(r.rows, "toastTitleOne", "toastTitle", { n: formatCount(r.rows) }),
      [
        plural(r.files, "toastFilesOne", "toastFiles"),
        r.fixes ? plural(r.fixes, "toastFixesOne", "toastFixes") : "",
        r.late ? plural(r.late, "toastLateOne", "toastLate") : "",
        r.duplicatesLeftOut ? plural(r.duplicatesLeftOut, "toastDupsOne", "toastDups") : "",
        t("toastUpdated"),
      ]
        .filter(Boolean)
        .join(" · "),
      { href: "#/rows", label: t("toastShowRows") },
    );
    location.hash = "#/overview";
  }

  // ---- events

  private async onClick(e: Event): Promise<void> {
    const el = e.target as HTMLElement;
    const q = el.closest<HTMLButtonElement>("button[data-quick]");
    if (q) {
      this.quick = q.dataset.quick as Quick;
      this.limit = PAGE;
      this.redraw();
      return;
    }
    const a = el.closest<HTMLAnchorElement>('a[href^="#late"], a[href^="#orphans"], a[href^="#dups"], a[href^="#invalid"]');
    if (a) {
      e.preventDefault();
      this.root.querySelector(a.getAttribute("href")!)?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    const b = el.closest<HTMLButtonElement>("button[data-imp]");
    if (!b || b.disabled) return;
    const p = this.project;
    const st = this.flow.staging;
    switch (b.dataset.imp) {
      case "choose": {
        const files = await pickWithInput(ACCEPT, true);
        await this.addFiles(files);
        break;
      }
      case "removeFile":
        st.remove(p, Number(b.dataset.key));
        this.rerender();
        break;
      case "guess":
        this.editor?.ed.guess();
        this.redraw();
        break;
      // the reading settings' editor (a drawer): open, Käytä, Peruuta
      case "readingOpen":
        this.editor?.ed.openReading();
        this.redraw();
        this.root.querySelector<HTMLElement>(".drawer")?.focus();
        break;
      case "readingApply":
        this.editor?.ed.applyReading();
        this.redraw();
        this.focusReadingOpener();
        break;
      case "readingCancel":
        this.cancelReading();
        break;
      case "dropMissing":
        this.editor?.ed.dropMissing();
        this.redraw();
        break;
      // "Uusi profiili" or "Tallennettu profiili": the focus stays on the choice
      case "profileMode":
        this.editor?.ed.setMode(b.dataset.mode === "saved" ? "saved" : "new");
        this.redraw();
        this.root.querySelector<HTMLElement>(`[data-imp="profileMode"][data-mode="${b.dataset.mode}"]`)?.focus();
        break;
      case "addPattern":
        this.editor?.ed.addPattern();
        this.redraw();
        this.root.querySelector<HTMLElement>('select[data-pf="use"]')?.focus();
        break;
      case "saveProfile":
        this.saveEditor(b);
        break;
      case "ruleOpen":
        this.openRule(b.dataset.g ?? "", b.dataset.id ?? "");
        break;
      case "ruleEdit":
        this.editRule(b.dataset.g ?? "", b.dataset.id ?? "");
        break;
      case "lateAdd":
      case "lateSkip": {
        const all = b.dataset.imp === "lateSkip";
        const boxes = [...this.root.querySelectorAll<HTMLInputElement>("input[data-late]")];
        const stored = { add: new Set<string>(), skip: [] as string[] };
        for (const x of boxes) {
          const [kind, id] = (x.dataset.late ?? "").split(":") as ["s" | "p", string];
          const add = !all && x.checked;
          if (kind === "s") {
            if (add) st.skipLate.delete(id);
            else st.skipLate.add(id);
          } else if (add) stored.add.add(id);
          else stored.skip.push(id);
        }
        this.flow.lateDecided = true;
        if (stored.add.size || stored.skip.length) {
          this.session.change((proj) => {
            if (stored.add.size) acceptLate(proj, stored.add);
            if (stored.skip.length) ignoreLate(proj, stored.skip);
          });
        }
        this.rerender();
        break;
      }
      case "dropInvalid": {
        const tx = b.dataset.tx ?? "";
        this.session.change((proj) => dropInvalid(proj, [tx]));
        break;
      }
      case "delFix":
        if (!(await ask(t("confirmDeleteFix"), { ok: t("remove"), danger: true }))) return;
        this.session.change((proj) => deleteFix(proj, b.dataset.id ?? ""));
        break;
      case "dupKeep":
      case "dupDrop": {
        const g = this.flow.data().review?.duplicateGroups[Number(b.dataset.i)];
        if (!g) return;
        this.session.change((proj) => decideDuplicates(proj, g, new Set(b.dataset.imp === "dupDrop" ? [newerRow(proj, g).txId] : [])));
        break;
      }
      case "allFiles":
        this.allFiles = !this.allFiles;
        this.redraw();
        break;
      case "moreRows": {
        const before = this.root.querySelectorAll("table.fix-table tbody > tr").length;
        this.limit += PAGE;
        this.redraw();
        refocusShowMore(this.root, '[data-imp="moreRows"]', "table.fix-table", before);
        break;
      }
      case "moreGroups": {
        const before = this.root.querySelectorAll("table.waiting-groups tbody > tr").length;
        this.groupLimit += PAGE;
        this.redraw();
        refocusShowMore(this.root, '[data-imp="moreGroups"]', "table.waiting-groups", before);
        break;
      }
      case "moreClassified": {
        const before = this.root.querySelectorAll("table.new-groups tbody > tr").length;
        this.classifiedLimit += PAGE;
        this.redraw();
        refocusShowMore(this.root, '[data-imp="moreClassified"]', "table.new-groups", before);
        break;
      }
      case "moreOld": {
        const before = this.root.querySelectorAll("table.old-groups tbody > tr").length;
        this.oldLimit += PAGE;
        this.redraw();
        refocusShowMore(this.root, '[data-imp="moreOld"]', "table.old-groups", before);
        break;
      }
      case "fixOpen":
      case "splitOpen": {
        const tx = b.dataset.tx ?? "";
        const r = this.stagedRow(tx);
        if (!r) return;
        this.fixFor = { txId: tx, mode: b.dataset.imp === "splitOpen" ? "split" : "fix" };
        const half = Math.round((r.amountOriginal / 2) * 100) / 100;
        this.parts = [
          { amount: half, class: r.class || "menot", category: r.category, subCategory: r.subCategory },
          { amount: Math.round((r.amountOriginal - half) * 100) / 100, class: r.class || "menot", category: "", subCategory: "" },
        ];
        this.redraw();
        break;
      }
      case "fixCancel":
        this.fixFor = null;
        this.redraw();
        break;
      case "fixSave": {
        const form = this.root.querySelector<HTMLElement>("[data-fix-form]");
        if (!form) return;
        const cls = form.querySelector<HTMLSelectElement>("[data-fixf=class]")!.value;
        const main = form.querySelector<HTMLInputElement>('[data-combo="main"] input')!.value.trim();
        const sub = form.querySelector<HTMLInputElement>('[data-combo="sub"] input')!.value.trim();
        st.setFix({ id: `k-${Date.now().toString(36)}`, txId: b.dataset.tx ?? "", class: cls, category: main, subCategory: sub });
        this.fixFor = null;
        this.rerender();
        break;
      }
      case "splitSave":
        st.setFix({
          id: `k-${Date.now().toString(36)}`,
          txId: b.dataset.tx ?? "",
          parts: this.parts.map((x) => ({ ...x, ...(x.owner ? {} : { owner: undefined }) })),
        });
        this.fixFor = null;
        this.rerender();
        break;
      case "partAdd":
        this.parts.push({ amount: 0, class: this.parts[0]?.class ?? "menot", category: "", subCategory: "" });
        this.redraw();
        break;
      case "partDel":
        this.parts.splice(Number(b.dataset.i), 1);
        this.redraw();
        break;
      case "unfix": {
        const f = st.fixes.find((x) => x.txId === b.dataset.tx);
        if (f) st.removeFix(f.id);
        this.rerender();
        break;
      }
      case "commit":
        runBusy(b, () => this.commit());
        break;
    }
  }

  private onChange(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const ed = this.editor?.ed;
    if (ed && el.dataset.pf) {
      if (el.dataset.pf === "use" || el.dataset.pf === "start") {
        ed.use(el.value);
        this.redraw();
        return;
      }
      // taken as typed (onInput): a redraw when the field is left would swallow a press on Save
      if (el.dataset.pf === "name" || el.dataset.pf === "filePattern") return;
      const reread = ed.setField(el.dataset.pf, el.value);
      if (reread) ed.reload();
      this.redraw();
      return;
    }
    if (ed && el.dataset.roleCol !== undefined) {
      // a role chosen on a column of the file
      ed.setRole(el.dataset.roleCol, el.value as Role);
      this.redraw();
      return;
    }
    if (el.dataset.ownerAcc) {
      // stored on import; until then only the choice is kept
      this.flow.staging.accountOwners[el.dataset.ownerAcc] = el.value;
      return;
    }
    if (el.dataset.keepdup) {
      const st = this.flow.staging;
      if ((el as HTMLInputElement).checked) st.keepDuplicates.add(el.dataset.keepdup);
      else st.keepDuplicates.delete(el.dataset.keepdup);
      this.rerender();
      return;
    }
    if (el.dataset.pfile !== undefined) {
      this.fileFilter = el.value;
      this.redraw();
      return;
    }
    if (el.dataset.partf) {
      const part = this.parts[Number(el.dataset.i)];
      if (!part) return;
      const k = el.dataset.partf;
      if (k === "amount") part.amount = parseNumber(el.value) || 0;
      else if (k === "class") part.class = el.value;
      else if (k === "owner") part.owner = el.value || undefined;
      this.redraw();
    }
  }

  private onInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    if (el.dataset.fq !== undefined) {
      this.fileQuery = el.value;
      this.showFiles();
      return;
    }
    if (el.dataset.pq !== undefined) {
      this.search = el.value;
      this.limit = PAGE;
      const pos = el.selectionStart;
      this.redraw();
      const again = this.root.querySelector<HTMLInputElement>("[data-pq]");
      again?.focus();
      if (pos !== null) again?.setSelectionRange(pos, pos);
      return;
    }
    if (el.dataset.gq !== undefined) {
      this.groupQuery = el.value;
      this.groupLimit = PAGE;
      const pos = el.selectionStart;
      this.redraw();
      const again = this.root.querySelector<HTMLInputElement>("[data-gq]");
      again?.focus();
      if (pos !== null) again?.setSelectionRange(pos, pos);
      return;
    }
    const ed = this.editor?.ed;
    if (ed && el.dataset.pf && el.type !== "number" && el.type !== "date") {
      ed.setField(el.dataset.pf, el.value);
      this.refreshEditorPreview();
      // typing in the reading settings' editor: its result line follows at once (the rest on leaving the field)
      const result = this.root.querySelector<HTMLElement>(".drawer [data-reading-result]");
      if (result) result.innerHTML = ed.readingResult();
    }
  }

  private refreshEditorPreview(): void {
    const ed = this.editor?.ed;
    const box = this.root.querySelector<HTMLElement>("[data-preview]");
    if (!ed) return;
    const p = this.project;
    // no preview in the editor of a profile with no file
    if (box) box.innerHTML = ed.previewCard(p.getSettings().defaultOwner);
    const problem = ed.problem();
    const pr = this.root.querySelector("[data-problem]");
    if (pr) pr.textContent = ed.saveNote();
    const save = this.root.querySelector<HTMLButtonElement>('[data-imp="saveProfile"]');
    if (save) save.disabled = problem !== "";
    const show = (el: HTMLElement | null, text: string) => {
      if (!el) return;
      el.textContent = text;
      el.hidden = text === "";
    };
    const wrong = ed.fieldProblem();
    for (const el of this.root.querySelectorAll<HTMLElement>("[data-field-error]"))
      show(el, wrong && wrong.field === el.dataset.fieldError ? wrong.text : "");
    show(this.root.querySelector("[data-replace-note]"), ed.replaceNote());
    const pattern = this.root.querySelector("[data-pattern-note]");
    if (pattern) pattern.textContent = ed.patternNote();
  }
}

const QUICK_LABEL: Record<Quick, TextKey> = { all: "quickAllRows", fixed: "quickFixed", dup: "quickDuplicates", late: "quickLate" };
