// Tapahtumat: the ledger rows behind any number, with the shared report bar, category filters,
// free-text search over every source column, CSV export of the shown rows, and an editor under a
// row to correct its transaction.
import { classTotals, matches, snapshotMonth, type RowFilter } from "../../analytics/measures";
import type { Period } from "../../analytics/period";
import type { ReportState } from "../../app/reportState";
import type { Session } from "../../app/session";
import { ledgerToCsv } from "../../engine/exportCsv";
import { isLocked } from "../../engine/lock";
import { fixOf } from "../../engine/fix";
import type { Fix, LedgerRow } from "../../engine/types";
import {
  bulkFix,
  canFixAmount,
  compiledRules,
  deleteTransaction,
  fixFromValues,
  fixOnWaiting,
  isWaiting,
  nextFixId,
  originalValues,
  setTransactionFix,
  type BulkResult,
  type FixValues,
} from "../../project/service";
import { bindCombos, combo, type ComboOption } from "../../ui/combo";
import { categoryOptions } from "../../ui/reserved";
import { RESERVED_PATHS } from "../../engine/reserved";
import { listOrMigration } from "../../project/categories";
import { dateField, parseDateField } from "../../ui/dateField";
import { ask } from "../../ui/dialog";
import { downloadFile } from "../../storage/projectFile";
import { formatCount, formatDate, formatInput, formatMoney, formatPercent } from "../../ui/format";
import { CLASSES, CLASS_LABEL, classTag, classification, uncategorisedTag } from "../../ui/classification";
import { html, option, raw } from "../../ui/html";
import { parseNumber } from "../../ui/numberField";
import { icon } from "../../ui/icons";
import { PeriodPicker } from "../../ui/periodPicker";
import { refocusShowMore, showMoreFoot } from "../../ui/showMore";
import { keepTableRoles } from "../../ui/tableRoles";
import { fmt, plural, t, type TextKey } from "../../ui/texts";
import { bindFilterBar, mmyyyy, reportBar } from "./common";

const PAGE = 200;

type SortKey = "date" | "description" | "account" | "class" | "owner" | "amount";

/** The columns a click on the heading sorts by, in table order. */
const SORTS: [SortKey, "colDate" | "colDescription" | "colAccount" | "colClassification" | "colOwner" | "colAmount"][] = [
  ["date", "colDate"],
  ["description", "colDescription"],
  ["account", "colAccount"],
  ["class", "colClassification"],
  ["owner", "colOwner"],
  ["amount", "colAmount"],
];

/** What a sort puts first, in words, for the list of sorts on a phone. */
function sortDirection(key: SortKey, desc: boolean): TextKey {
  if (key === "date") return desc ? "sortNewest" : "sortOldest";
  if (key === "amount") return desc ? "sortLargest" : "sortSmallest";
  return desc ? "sortZA" : "sortAZ";
}

function compareRows(key: SortKey): (a: LedgerRow, b: LedgerRow) => number {
  const text = (f: (r: LedgerRow) => string) => (a: LedgerRow, b: LedgerRow) =>
    f(a).localeCompare(f(b), undefined, { sensitivity: "base" });
  switch (key) {
    case "date":
      return (a, b) => a.date.localeCompare(b.date);
    case "amount":
      return (a, b) => a.amount - b.amount;
    case "description":
      return text((r) => r.description);
    case "account":
      return text((r) => r.account);
    case "owner":
      return text((r) => r.owner);
    case "class":
      return text((r) => `${r.class}\u0001${r.category}\u0001${r.subCategory}`);
  }
}

/** The rows of the pool that every filter leaves, in the chosen order. */
export function filterRows(
  pool: readonly LedgerRow[],
  o: {
    period: Period;
    filter: RowFilter;
    query: string;
    /** Every source column of a transaction as one lower-case string (RowsScreen.sources). */
    sources: ReadonlyMap<string, string>;
    /** Given: only the rows that one of these corrections changed. */
    fixesByTx: ReadonlyMap<string, Fix[]> | null;
    sort: { key: SortKey; desc: boolean };
  },
): LedgerRow[] {
  // one form for a letter in the search and in the rows, as in rule matching ("ä" as one character or as "a" and a mark)
  const q = o.query.trim().normalize("NFC").toLowerCase();
  const found = (r: LedgerRow) => {
    const own = [
      r.date,
      r.account,
      r.description,
      r.info,
      r.class,
      r.category,
      r.subCategory,
      r.ruleId,
      r.sourceFile,
      r.owner,
      String(r.amount),
    ]
      .join(" ")
      .normalize("NFC")
      .toLowerCase();
    return own.includes(q) || (o.sources.get(r.txId) ?? "").includes(q);
  };
  const compare = compareRows(o.sort.key);
  return pool
    .filter((r) => r.month >= o.period.from && r.month <= o.period.to && matches(r, o.filter))
    .filter((r) => !o.fixesByTx || fixOf(r, o.fixesByTx.get(r.txId) ?? []) !== undefined)
    .filter((r) => !q || found(r))
    .sort((a, b) => {
      const c = compare(a, b);
      // rows that tie stay newest first
      return (o.sort.desc ? -c : c) || b.date.localeCompare(a.date) || a.rowId.localeCompare(b.rowId);
    });
}

/**
 * The row count and the totals of the shown rows, one per class in the order of the class filter,
 * rows with no class last. One total of all rows would add month-end balances to the money that
 * moved. A balance class shows the shown rows' balance at `balanceMonth` (the Dashboard's month for
 * the period), with the month; with no shown row in that month it has no total.
 */
export function classTotalsLine(rows: readonly LedgerRow[], balanceMonth: string): string {
  const place = (cls: string) =>
    cls === "" ? CLASSES.length + 1 : ((i) => (i < 0 ? CLASSES.length : i))((CLASSES as readonly string[]).indexOf(cls));
  const totals = classTotals(rows, balanceMonth).sort((a, b) => place(a.class) - place(b.class));
  return html`<div class="class-totals small muted">
    <span>${plural(rows.length, "nRowsOne", "nRows", { n: formatCount(rows.length) })}</span>
    ${raw(
      totals
        .map(
          (c) =>
            html`<span
              >${raw(c.class ? classTag(c.class) : uncategorisedTag())}<b class="num">${formatMoney(c.total)}</b
              >${c.month ? ` ${mmyyyy(c.month)}` : ""}</span
            >`,
        )
        .join(""),
    )}
  </div>`;
}

export class RowsScreen {
  private local: RowFilter = {};
  private query = "";
  private limit = PAGE;
  private openRow: string | null = null;
  /** The row whose fix editor is open. */
  private fixRow: string | null = null;
  /** The column the rows are sorted by: the newest first until a heading is clicked. */
  private sort: { key: SortKey; desc: boolean } = { key: "date", desc: true };
  /** Row ids ticked for a bulk edit. Only the rows that are shown count. */
  private selected = new Set<string>();
  private bulkOpen = false;
  /** Show only the rows that a correction changed. */
  private onlyFixed = false;
  /** The last bulk edit, when it left something as it was: shown over the table until closed. */
  private bulkLeft: BulkResult | null = null;
  private sourceText: { revision: number; map: Map<string, string> } | null = null;
  private readonly picker: PeriodPicker;

  constructor(
    private readonly root: HTMLElement,
    private readonly state: ReportState,
    private readonly session: Session,
  ) {
    this.picker = new PeriodPicker({
      first: () => this.state.model()?.firstMonth ?? "",
      last: () => this.state.model()?.lastMonth ?? "",
      onChange: (from, to) => {
        // a click-through's filter stays; only its period follows the picker
        const d = this.state.drill;
        this.state.drill = d ? (d.period ? { ...d, period: { from, to } } : d) : null;
        this.state.set({ preset: "custom", custom: { from, to } });
      },
    });
    bindFilterBar(root, state);
    root.addEventListener("change", (e) => {
      const el = e.target as HTMLSelectElement;
      const pick = (el as unknown as HTMLInputElement).dataset.pick;
      if (pick !== undefined) return this.onPick(pick, (el as unknown as HTMLInputElement).checked);
      if (el.dataset.rowfixed !== undefined) {
        this.onlyFixed = el.value === "1";
        this.limit = PAGE;
        this.render();
        return;
      }
      if (el.dataset.rowsorts !== undefined) {
        const [key, dir] = el.value.split(" ");
        this.sort = { key: key as SortKey, desc: dir === "desc" };
        this.limit = PAGE;
        this.render();
        this.root.querySelector<HTMLSelectElement>("select[data-rowsorts]")?.focus();
        return;
      }
      const k = el.dataset.rowf;
      if (!k) return;
      (this.local as Record<string, string | undefined>)[k] = el.value === "" ? undefined : el.value;
      if (k === "class") this.local.category = this.local.subCategory = undefined;
      if (k === "category") this.local.subCategory = undefined;
      this.limit = PAGE;
      this.render();
    });
    root.addEventListener("input", (e) => {
      const el = e.target as HTMLInputElement;
      if (el.dataset.rowq === undefined) return;
      this.query = el.value;
      this.limit = PAGE;
      const pos = el.selectionStart;
      this.render();
      const again = this.root.querySelector<HTMLInputElement>("[data-rowq]");
      again?.focus();
      if (pos !== null) again?.setSelectionRange(pos, pos);
    });
    root.addEventListener("click", (e) => this.onClick(e));
    bindCombos(root, {
      options: (name, el) => this.fixChoices(name, el),
      noun: (name) => t(name === "subCategory" ? "nounSub" : "nounMain"),
    });
  }

  /** From the category list: the categories of the editor's class, the subcategories of its category. */
  private fixChoices(name: string, el: HTMLElement): ComboOption[] {
    const p = this.session.state.project;
    if (!p) return [];
    const form = el.closest<HTMLElement>(".fix-editor, .bulk-form");
    const val = (k: string) => form?.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-fixv="${k}"]`)?.value ?? "";
    const list = listOrMigration(p, RESERVED_PATHS);
    return name === "category"
      ? categoryOptions(list, "category", val("class"))
      : categoryOptions(list, "subCategory", val("class"), val("category"));
  }

  /** A row's fixes by its transaction: its ruleId cannot tell a fix id from a rule id. */
  private fixesByTx(): Map<string, Fix[]> {
    const out = new Map<string, Fix[]>();
    for (const f of this.session.state.project?.getFixes() ?? []) out.set(f.txId, [...(out.get(f.txId) ?? []), f]);
    return out;
  }

  /** Every source column of each transaction as one lower-case string, for search. */
  private sources(): Map<string, string> {
    const s = this.session.state;
    if (!s.project) return new Map();
    if (this.sourceText?.revision !== s.revision) {
      const map = new Map(
        s.project.getSourceRows().map((r) => [r.txId, Object.values(r.columns).join(" ").normalize("NFC").toLowerCase()]),
      );
      this.sourceText = { revision: s.revision, map };
    }
    return this.sourceText.map;
  }

  private shown(): { rows: LedgerRow[]; period: Period; filter: RowFilter } | null {
    const m = this.state.model();
    const barPeriod = this.state.period();
    if (!m || !barPeriod) return null;
    const drill = this.state.drill;
    const p: Period = drill?.period ?? barPeriod;
    const pool =
      drill?.target !== undefined
        ? this.state.targetRows(drill.target, p)
        : drill?.rule !== undefined
          ? this.state.ruleRows(drill.rule, p)
          : drill?.rowType === "Target"
            ? m.targets
            : m.rows;
    const filter: RowFilter = { ...this.local, ...(drill?.filter ?? {}) };
    const rows = filterRows(pool, {
      period: p,
      filter,
      query: this.query,
      sources: this.query.trim() ? this.sources() : new Map(),
      fixesByTx: this.onlyFixed ? this.fixesByTx() : null,
      sort: this.sort,
    });
    return { rows, period: p, filter };
  }

  render(): void {
    const m = this.state.model();
    const res = this.shown();
    if (!m || !res) {
      this.root.innerHTML = html`<div class="page-head">
          <div>
            <div class="eyebrow">${t("navGroupReports")}</div>
            <h1>${t("navRows")}</h1>
          </div>
        </div>
        <section class="card empty-state">
          <h3>${t("overviewEmptyTitle")}</h3>
          <p class="muted">${t("rowsEmptyBody")}</p>
          <a class="btn primary" href="#/import/files">${raw(icon("import"))}${t("importFilesLink")}</a>
        </section>`;
      return;
    }
    const { rows, period: p, filter } = res;
    this.picker.set(p.from, p.to);
    const drill = this.state.drill;
    const inPeriod = m.rows.filter((r) => r.month >= p.from && r.month <= p.to);
    const values = (key: "class" | "category" | "subCategory") =>
      [...new Set(inPeriod.filter((r) => matches(r, { ...filter, [key]: undefined })).map((r) => r[key].toLowerCase()))]
        .filter(Boolean)
        .sort();
    const select = (key: "class" | "category" | "subCategory", all: string) => {
      const cur = filter[key] ?? "";
      const locked = drill?.filter[key] !== undefined;
      return html`<select data-rowf="${key}" aria-label="${all}" ${raw(locked ? "disabled" : "")}>
        <option value="">${all}</option>
        ${raw(
          values(key)
            .map((v) => option(v, v, v === cur))
            .join(""),
        )}
      </select>`;
    };
    const account = filter.account ?? "";
    const accounts = [...new Set(inPeriod.filter((r) => matches(r, { ...filter, account: undefined })).map((r) => r.account))]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    if (account && !accounts.includes(account)) accounts.unshift(account);
    const accountSelect = html`<select data-rowf="account" aria-label="${t("allAccounts")}">
      <option value="">${t("allAccounts")}</option>
      ${raw(accounts.map((v) => option(v, v, v === account)).join(""))}
    </select>`;
    const middle = html`<label class="search"
        >${raw(icon("search"))}<input
          type="search"
          data-rowq
          value="${this.query}"
          placeholder="${t("searchRowsPlaceholder")}"
          aria-label="${t("searchRowsPlaceholder")}"
      /></label>
      ${raw(accountSelect)}${raw(select("class", t("allClasses")))}${raw(select("category", t("allCategories")))}${raw(select("subCategory", t("allSubCategories")))}
      <select data-rowfixed aria-label="${t("fixedFilterAll")}">
        <option value="">${t("fixedFilterAll")}</option>
        <option value="1" ${raw(this.onlyFixed ? "selected" : "")}>${t("fixedFilterOnly")}</option>
      </select>
      <button
        type="button"
        class="ghost icon-only"
        data-rowact="clear"
        title="${t("resetFilters")}"
        aria-label="${t("resetFilters")}"
        ${raw(this.filtered() ? "" : "disabled")}
      >
        ${raw(icon("eraser"))}
      </button>`;

    const chips: string[] = [];
    const chip = (label: string, key: string) =>
      html`<button type="button" class="pill accent chip" data-chip="${key}" title="${t("removeFilter")}">
        ${label} ${raw(icon("x"))}
      </button>`;
    if (filter.class) chips.push(chip(`${t("fieldClass")}: ${filter.class}`, "class"));
    if (filter.category) chips.push(chip(`${t("fieldCategory")}: ${filter.category}`, "category"));
    if (filter.subCategory) chips.push(chip(`${t("fieldSubCategory")}: ${filter.subCategory}`, "subCategory"));
    if (filter.classes) chips.push(chip(filter.classes.join(" + "), "drill"));
    if (filter.categories) chips.push(chip(filter.categories.join(" + "), "drill"));
    if (filter.account) chips.push(chip(`${t("colAccount")}: ${filter.account}`, "account"));
    if (filter.description) chips.push(chip(filter.description, "drill"));
    if (this.onlyFixed) chips.push(chip(t("fixedFilterOnly"), "fixed"));
    if (this.query.trim()) chips.push(chip(`${t("searchChip")}: ${this.query.trim()}`, "query"));
    // a click-through's dates are in the period picker: one place for the period, no chip for it
    if (drill?.target !== undefined) chips.push(chip(`${t("goalChip")}: ${drill.target}`, "drill"));
    if (drill?.rule !== undefined) chips.push(chip(`${t("ruleChip")}: ${drill.rule}`, "drill"));
    const lockedThrough = this.session.state.project?.getSettings().lockedThrough ?? "";
    const fixList = this.session.state.project?.getFixes() ?? [];
    const fixesByTx = this.fixesByTx();

    // a tick counts only while its row is shown: a filter that hides a row also drops it from the edit
    const shownIds = new Set(rows.map((r) => r.rowId));
    for (const id of this.selected) if (!shownIds.has(id)) this.selected.delete(id);
    const pickable = rows.filter((r) => r.rowType === "Actual");
    const picked = this.selected.size;
    if (picked === 0) this.bulkOpen = false;
    const allPicked = pickable.length > 0 && picked === pickable.length;
    const th = SORTS.map(([key, label]) => {
      const on = this.sort.key === key;
      // the name is on the cell too: on a phone its button is hidden, and screen readers still name the column
      return html`<th
        class="${key === "amount" ? "num" : ""}"
        aria-label="${t(label)}"
        aria-sort="${on ? (this.sort.desc ? "descending" : "ascending") : "none"}"
      >
        <button type="button" class="th-sort ${on ? "on" : ""}" data-rowsort="${key}" title="${t("sortBy")}">
          ${t(label)}<span aria-hidden="true">${on ? (this.sort.desc ? "\u25be" : "\u25b4") : ""}</span>
        </button>
      </th>`;
    }).join("");
    const pickAll = html`<input
      type="checkbox"
      data-pick=""
      aria-label="${t("bulkPickAll")}"
      title="${t("bulkPickAll")}"
      ${allPicked ? "checked" : ""}
      ${pickable.length ? "" : "disabled"}
    />`;
    // a phone shows no table heading: its two controls are here instead
    const rowsTools = html`<div class="rows-tools">
      <label>${raw(pickAll)}${t("pickAll")}</label>
      <select data-rowsorts aria-label="${t("sortOrder")}">
        ${raw(
          SORTS.flatMap(([key, label]) =>
            (key === "date" || key === "amount" ? [true, false] : [false, true]).map((desc) => ({ key, label, desc })),
          )
            .map(
              ({ key, label, desc }) =>
                html`<option
                  value="${key} ${desc ? "desc" : "asc"}"
                  ${raw(this.sort.key === key && this.sort.desc === desc ? "selected" : "")}
                >
                  ${t(label)}: ${t(sortDirection(key, desc))}
                </option>`,
            )
            .join(""),
        )}
      </select>
    </div>`;
    const bulkBar = picked
      ? html`<div class="bulk-bar">
            <b>${fmt(picked === 1 ? "bulkPickedOne" : "bulkPicked", { n: formatCount(picked) })}</b>
            <span class="grow"></span>
            <button type="button" class="sm ghost" data-rowact="pickNone">${t("bulkClear")}</button>
            <button type="button" class="sm ${this.bulkOpen ? "on" : ""}" data-rowact="bulkEdit" aria-expanded="${String(this.bulkOpen)}">
              ${raw(icon("pencil"))}${t("bulkEdit")}
            </button>
          </div>
          ${raw(this.bulkOpen ? this.bulkForm(picked) : "")}`
      : "";

    const body = rows
      .slice(0, this.limit)
      .map((r) => {
        const fixed = fixOf(r, fixesByTx.get(r.txId) ?? []) !== undefined;
        const cls = classification(r.class, r.category, r.subCategory);
        const owner = r.split
          ? html`${r.owner} ${formatPercent(r.share, { digits: 1, trim: true })} <span class="pill accent">${t("sharedPill")}</span>`
          : html`${r.owner}`;
        const acts =
          r.rowType === "Actual"
            ? html`<button
                type="button"
                class="sm ghost icon-only ${this.fixRow === r.rowId ? "on" : ""}"
                data-rowact="fix"
                data-row="${r.rowId}"
                title="${t("edit")}"
                aria-label="${t("edit")}"
                aria-expanded="${String(this.fixRow === r.rowId)}"
              >
                ${raw(icon("pencil"))}
              </button>`
            : "";
        const open = this.openRow === r.rowId;
        const detail = open
          ? html`<tr class="row-detail">
              <td colspan="8" class="small muted">
                ${t("sourceFileLabel")} <span class="mono">${r.sourceFile}</span>${raw(
                  fixed
                    ? html` · <a href="#/settings/fixes">${t("fixPill")} ${r.ruleId}</a>`
                    : r.ruleId
                      ? html` ·
                          <a href="#/settings/rules/${encodeURIComponent(r.ruleId)}" title="${t("openRule")}"
                            >${fmt("ruleShortN", { id: r.ruleId })}</a
                          >`
                      : "",
                )}
                · ${isLocked(r.month, lockedThrough) ? t("monthLockedShort") : t("monthOpenShort")}
              </td>
            </tr>`
          : "";
        const editor = this.fixRow === r.rowId ? this.fixEditor(r, fixList, lockedThrough) : "";
        return (
          html`<tr class="${r.rowType === "Target" ? "target-row" : ""} ${open ? "open" : ""}" data-open="${r.rowId}">
            <td class="r-pick">
              ${raw(
                r.rowType === "Actual"
                  ? html`<input
                      type="checkbox"
                      data-pick="${r.rowId}"
                      aria-label="${t("bulkPickRow")}"
                      ${this.selected.has(r.rowId) ? "checked" : ""}
                    />`
                  : "",
              )}
            </td>
            <td class="num r-date">${formatDate(r.date)}</td>
            <td class="r-desc">${r.description}${raw(r.info ? html`<div class="small muted">${r.info}</div>` : "")}</td>
            <td class="r-account" title="${r.account}">${r.account}</td>
            <td class="r-class">
              ${raw(cls)}${raw(fixed ? html` <span class="pill warn" title="${t("fixedTitle")}">${t("fixedPill")}</span>` : "")}
            </td>
            <td class="r-owner">${raw(owner)}</td>
            <td class="num r-amount ${r.amount < 0 ? "down" : "up"}">${formatMoney(r.amount)}</td>
            <td class="row-actions">${raw(acts)}</td>
          </tr>` +
          editor +
          detail
        );
      })
      .join("");

    this.root.innerHTML = html` <div class="page-head">
        <div>
          <div class="eyebrow">${t("navGroupReports")}</div>
          <h1>${t("navRows")}</h1>
        </div>
        <div class="filters"><button type="button" data-rowact="csv" title="${t("csvHelp")}">${raw(icon("download"))}CSV</button></div>
      </div>
      ${raw(reportBar(this.state, m, "", middle))}
      <div class="actions chips">
        ${raw(chips.join(""))}${raw(chips.length ? html`<button type="button" class="sm ghost" data-rowact="clear">${t("clearFilters")}</button>` : "")}
        <span class="grow"></span>${raw(classTotalsLine(rows, snapshotMonth(m, p) ?? p.to))}
      </div>
      ${raw(this.bulkLeftNote())}
      <section class="card flush">
        ${raw(rowsTools)}${raw(bulkBar)}
        <div class="table-wrap">
          <table class="rows-table">
            <thead>
              <tr>
                <th class="r-pick">${raw(pickAll)}</th>
                ${raw(th)}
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
        ${raw(showMoreFoot(Math.min(this.limit, rows.length), rows.length, "showingRows", ["rowact", "more"]))}
      </section>`;
    this.picker.mount(this.root.querySelector<HTMLElement>("[data-period]"));
    for (const all of this.root.querySelectorAll<HTMLInputElement>('[data-pick=""]')) all.indeterminate = picked > 0 && !allPicked;
    keepTableRoles(this.root);
  }

  /** After a bulk edit that could not reach every row: how many stayed, why, and where to open the months. */
  private bulkLeftNote(): string {
    const left = this.bulkLeft;
    if (!left) return "";
    return html`<div class="note small bulk-left" role="status">
      ${raw(icon(left.locked ? "lock" : "info"))}
      <div>
        ${fmt(left.changed === 1 ? "bulkDoneOne" : "bulkDone", { n: formatCount(left.changed) })}
        ${raw(
          left.locked ? html`${fmt("bulkLeftLocked", { n: formatCount(left.locked) })} <a href="#/project">${t("bulkOpenMonths")}</a>` : "",
        )}
        ${left.other ? fmt("bulkLeftOther", { n: formatCount(left.other) }) : ""}
        ${left.keptSubCategories.length ? fmt("bulkKeptSub", { names: left.keptSubCategories.join(", ") }) : ""}
      </div>
      <button type="button" class="sm ghost icon-only" data-rowact="bulkLeftClose" title="${t("close")}" aria-label="${t("close")}">
        ${raw(icon("x"))}
      </button>
    </div>`;
  }

  /** A tick on a row, or on the heading: every shown row that can be corrected, or none. */
  private onPick(rowId: string, on: boolean): void {
    if (rowId === "") {
      this.selected = new Set(on ? (this.shown()?.rows ?? []).filter((r) => r.rowType === "Actual").map((r) => r.rowId) : []);
    } else if (on) this.selected.add(rowId);
    else this.selected.delete(rowId);
    this.render();
  }

  /** The form over the table that sets the same values on every ticked row. An empty field changes nothing. */
  private bulkForm(n: number): string {
    const field = (label: string, input: string) => html`<label class="field">${label}${raw(input)}</label>`;
    return html`<div class="bulk-form fix-form">
      <div class="fix-fields">
        ${raw(field(t("colDescription"), html`<input data-fixv="description" placeholder="${t("bulkKeep")}" />`))}
        ${raw(
          field(
            t("fieldClass"),
            html`<select data-fixv="class">
              <option value="">${t("bulkKeep")}</option>
              ${raw(CLASSES.map((c) => option(c, t(CLASS_LABEL[c]!))).join(""))}
            </select>`,
          ),
        )}
        ${raw(field(t("fieldCategory"), combo("category", "", { label: t("fieldCategory"), attrs: html`data-fixv="category"` })))}
        ${raw(field(t("fieldSubCategory"), combo("subCategory", "", { label: t("fieldSubCategory"), attrs: html`data-fixv="subCategory"` })))}
      </div>
      <div class="actions">
        <span class="small muted">${t("bulkHint")}</span><span class="grow"></span>
        <button type="button" class="sm ghost" data-rowact="bulkEdit">${t("cancel")}</button>
        <button type="button" class="sm primary" data-rowact="bulkSave">
          ${fmt(n === 1 ? "bulkSaveOne" : "bulkSave", { n: formatCount(n) })}
        </button>
      </div>
    </div>`;
  }

  private saveBulk(): void {
    const p = this.session.state.project;
    const box = this.root.querySelector<HTMLElement>(".bulk-form");
    const res = this.shown();
    if (!p || !box || !res) return;
    const val = (k: string) => (box.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-fixv="${k}"]`)?.value ?? "").trim();
    const cls = val("class");
    if (!val("description") && !cls) {
      this.session.showError(t("bulkNothing"));
      return;
    }
    if (cls && !val("category")) {
      this.session.showError(t("bulkNeedsCategory"));
      return;
    }
    const txIds = [...new Set(res.rows.filter((r) => this.selected.has(r.rowId)).map((r) => r.txId))];
    let out: BulkResult = { changed: 0, locked: 0, other: 0, keptSubCategories: [] };
    this.session.change((proj) => {
      out = bulkFix(proj, txIds, {
        description: val("description") || undefined,
        ...(cls ? { class: cls, category: val("category"), subCategory: val("subCategory") } : {}),
      });
    });
    this.selected.clear();
    this.bulkOpen = false;
    this.bulkLeft = out.locked || out.other || out.keptSubCategories.length ? out : null;
    this.render();
  }

  /** Ends a click-through, keeping the period the picker shows, so the dates do not jump. */
  private endDrill(): void {
    const period = this.state.drill?.period;
    this.state.drill = null;
    if (period) this.state.set({ preset: "custom", custom: period });
    else this.render();
  }

  private onClick(e: Event): void {
    const el = e.target as HTMLElement;
    const chipBtn = el.closest<HTMLButtonElement>("button[data-chip]");
    if (chipBtn) {
      const k = chipBtn.dataset.chip!;
      const drill = this.state.drill;
      if (k === "query") this.query = "";
      else if (k === "fixed") this.onlyFixed = false;
      else if (k === "drill") return this.endDrill();
      else {
        (this.local as Record<string, string | undefined>)[k] = undefined;
        // a filter that came with the click: take it out of the click-through too
        if (drill && drill.filter[k as keyof RowFilter] !== undefined) {
          const filter = { ...drill.filter, [k]: undefined };
          if (drill.target === undefined && drill.rule === undefined && Object.values(filter).every((v) => v === undefined))
            return this.endDrill();
          this.state.drill = { ...drill, filter };
        }
      }
      this.render();
      return;
    }
    const sortBtn = el.closest<HTMLButtonElement>("button[data-rowsort]");
    if (sortBtn) {
      const key = sortBtn.dataset.rowsort as SortKey;
      // the same heading again turns the order; a new one starts with the largest or newest for numbers and dates, A first for texts
      this.sort = this.sort.key === key ? { key, desc: !this.sort.desc } : { key, desc: key === "date" || key === "amount" };
      this.limit = PAGE;
      this.render();
      this.root.querySelector<HTMLButtonElement>(`button[data-rowsort="${key}"]`)?.focus();
      return;
    }
    const b = el.closest<HTMLButtonElement>("button[data-rowact]");
    if (!b) {
      const tr = el.closest<HTMLTableRowElement>("tr[data-open]");
      // a drag that marks text ends in a click too: it must not open or close the row, or the marked text is lost
      const marking = (window.getSelection()?.toString() ?? "") !== "";
      if (tr && !marking && !el.closest("button, a, input, select")) {
        this.openRow = this.openRow === tr.dataset.open ? null : (tr.dataset.open ?? null);
        this.render();
      }
      return;
    }
    switch (b.dataset.rowact) {
      case "clear":
        this.local = {};
        this.query = "";
        this.onlyFixed = false;
        this.endDrill();
        break;
      case "more": {
        const before = this.root.querySelectorAll("table.rows-table tbody > tr").length;
        this.limit += PAGE;
        this.render();
        refocusShowMore(this.root, '[data-rowact="more"]', "table.rows-table", before);
        break;
      }
      case "csv": {
        const res = this.shown();
        if (res) downloadFile(new TextEncoder().encode(ledgerToCsv(res.rows)), "final_data.csv", "text/csv;charset=utf-8");
        break;
      }
      case "fix":
        this.fixRow = this.fixRow === b.dataset.row ? null : (b.dataset.row ?? null);
        this.render();
        this.root.querySelector<HTMLInputElement>(".fix-editor input, .fix-editor select")?.focus();
        break;
      case "bulkLeftClose":
        this.bulkLeft = null;
        this.render();
        break;
      case "pickNone":
        this.selected.clear();
        this.render();
        break;
      case "bulkEdit":
        this.bulkOpen = !this.bulkOpen;
        this.render();
        this.root.querySelector<HTMLInputElement>(".bulk-form input")?.focus();
        break;
      case "bulkSave":
        this.saveBulk();
        break;
      case "fixCancel":
        this.fixRow = null;
        this.render();
        break;
      case "txDelete":
        void this.deleteTx();
        break;
      case "fixSave":
      case "fixRemove":
        this.saveFix(b.dataset.rowact === "fixRemove");
        break;
    }
  }

  /** Another project is shown, or none: the filters, the sort and the open and ticked rows are of the old one. */
  projectChanged(): void {
    this.local = {};
    this.query = "";
    this.onlyFixed = false;
    this.sort = { key: "date", desc: true };
    this.limit = PAGE;
    this.openRow = this.fixRow = null;
    this.selected.clear();
    this.bulkOpen = false;
    this.bulkLeft = null;
  }

  /** True when a filter of this page (not the report bar's period or member) is set. */
  private filtered(): boolean {
    return (
      Object.values(this.local).some((v) => v !== undefined) || this.query.trim() !== "" || this.onlyFixed || this.state.drill !== null
    );
  }

  /** Deletes the open row's transaction after asking. */
  private async deleteTx(): Promise<void> {
    const p = this.session.state.project;
    const r = p?.getLedger().find((x) => x.rowId === this.fixRow);
    if (!p || !r) return;
    const what = `${formatDate(r.date)} · ${r.description} · ${formatMoney(r.amountOriginal)}`;
    if (!(await ask(fmt("confirmDeleteTx", { what }), { ok: t("deleteTx"), danger: true }))) return;
    let ok = true;
    this.session.change((proj) => {
      ok = deleteTransaction(proj, r.txId);
    });
    if (!ok) {
      this.session.showError(t("monthLockedBody"));
      return;
    }
    this.fixRow = null;
    this.render();
  }

  /** The transaction's values before any fix, or null when its source row is gone. */
  private original(txId: string): FixValues | null {
    const p = this.session.state.project;
    const row = p?.getSourceRows().find((x) => x.txId === txId);
    return p && row ? originalValues(row, compiledRules(p)) : null;
  }

  /** The editor under a row: the transaction's fields as they are now, saved as a fix. */
  private fixEditor(r: LedgerRow, fixes: Fix[], lockedThrough: string): string {
    const wrap = (body: string) =>
      html`<tr class="fix-editor">
        <td colspan="8">${raw(body)}</td>
      </tr>`;
    if (isLocked(r.month, lockedThrough)) {
      return wrap(
        html`<div class="note small">
          ${raw(icon("lock"))}
          <div><b>${t("monthLockedTitle")}</b> ${t("monthLockedBody")}</div>
        </div>`,
      );
    }
    if (fixes.some((f) => f.txId === r.txId && f.parts)) {
      return wrap(
        html`<div class="note small">
          ${raw(icon("fix"))}
          <div>${raw(fmt("fixSplitElsewhere", { link: html`<a href="#/settings/fixes">${t("fixSplitLink")}</a>` }))}</div>
        </div>`,
      );
    }
    const p = this.session.state.project;
    const orig = this.original(r.txId);
    if (!p || !orig) return wrap(html`<p class="small bad-text">${t("fixNoRow")}</p>`);
    const fix = fixes.find((f) => f.txId === r.txId && !f.parts);
    const cls = r.class.toLowerCase();
    const field = (label: string, input: string) => html`<label class="field">${label}${raw(input)}</label>`;
    const text = (k: string, v: string) => html`<input data-fixv="${k}" value="${v}" />`;
    const choices = (k: string, v: string, label: string) => field(label, combo(k, v, { label, attrs: html`data-fixv="${k}"` }));
    const was = [
      formatDate(orig.date),
      orig.description,
      formatMoney(orig.amount ?? 0),
      [orig.class, orig.category, orig.subCategory].filter(Boolean).join(" › ") || t("uncategorised"),
    ].join(" · ");
    return wrap(
      html`<div class="fix-form">
        <div class="fix-head"><b>${t("fixEditTitle")}</b><span class="small muted">${t("fixOriginal")}: ${was}</span></div>
        <div class="fix-fields">
          ${raw(field(t("colDate"), dateField(r.date, html`data-fixv="date" aria-label="${t("colDate")}"`)))}
          ${raw(field(t("colDescription"), text("description", r.description)))} ${raw(field(t("colInfo"), text("info", r.info)))}
          ${raw(!canFixAmount(p, r) ? "" : field(t("colAmount"), html`<input class="num-input" data-fixv="amount" inputmode="decimal" value="${formatInput(r.amount, 2)}" />`))}
          ${raw(
            field(
              t("fieldClass"),
              html`<select data-fixv="class">
                ${raw(cls ? "" : option("", "-", true))}${raw(CLASSES.map((c) => option(c, t(CLASS_LABEL[c]!), cls === c)).join(""))}
              </select>`,
            ),
          )}
          ${raw(choices("category", r.category, t("fieldCategory")))} ${raw(choices("subCategory", r.subCategory, t("fieldSubCategory")))}
        </div>
        <div class="actions">
          <span class="small muted">${t("fixEditHint")}</span><span class="grow"></span>
          <button type="button" class="sm ghost danger" data-rowact="txDelete">${t("deleteTx")}</button>
          ${raw(fix ? html`<button type="button" class="sm ghost danger" data-rowact="fixRemove">${t("removeFix")}</button>` : "")}
          <button type="button" class="sm ghost" data-rowact="fixCancel">${t("cancel")}</button>
          <button type="button" class="sm primary" data-rowact="fixSave">${t("saveFix")}</button>
        </div>
      </div>`,
    );
  }

  private saveFix(remove: boolean): void {
    const p = this.session.state.project;
    const r = p?.getLedger().find((x) => x.rowId === this.fixRow);
    const box = this.root.querySelector<HTMLElement>(".fix-editor");
    if (!p || !r || !box) return;
    const orig = this.original(r.txId);
    if (!orig) return;
    const val = (k: string) => box.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-fixv="${k}"]`)?.value ?? "";
    const amountText = val("amount").trim();
    const amount = parseNumber(amountText);
    if (amountText && !Number.isFinite(amount)) {
      this.session.showError(t("badNumber"));
      return;
    }
    const old = p.getFixes().find((f) => f.txId === r.txId && !f.parts);
    const wanted: FixValues = {
      date: parseDateField(val("date")) ?? "",
      description: val("description"),
      info: val("info"),
      amount: r.split || !amountText ? undefined : amount,
      class: val("class"),
      category: val("category"),
      subCategory: val("subCategory"),
    };
    const id = old?.id ?? nextFixId(p.getFixes());
    const fix = remove
      ? null
      : isWaiting(p, r.txId)
        ? fixOnWaiting(id, r, old, wanted)
        : fixFromValues(id, r.txId, orig, wanted, old?.owner);
    let locked: string[] = [];
    this.session.change((proj) => {
      locked = setTransactionFix(proj, r.txId, fix);
    });
    if (locked.length) {
      this.session.showError(fmt("fixLocked", { ids: locked.join(", "), m: p.getSettings().lockedThrough }));
      return;
    }
    this.fixRow = null;
    this.render();
  }
}
