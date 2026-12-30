// Renders a ledger diff month by month: each month opens to show which classification totals change
// and which rows change, and how.
import type { LedgerDiff, RowChange } from "../engine/diff";
import type { LedgerRow } from "../engine/types";
import { formatCount, formatDate, formatMoney } from "./format";
import { html, raw } from "./html";
import { fmt, plural, t, type TextKey } from "./texts";

/** Rows shown in one month; the rest are counted. */
const MAX_ROWS = 100;

function label(r: LedgerRow): string {
  return [r.class, r.category, r.subCategory].filter(Boolean).join(" / ") || "-";
}

const CLASS_FIELDS = ["class", "category", "subCategory"] as const;
const classChanges = (c: RowChange) => c.fields.some((f) => (CLASS_FIELDS as readonly string[]).includes(f));

/** A changed row's change in words: one part per kind of field that differs. */
function changeText(c: RowChange, withClass = true): string {
  const parts: string[] = [];
  if (withClass && classChanges(c)) parts.push(`${t("colClassification")}: ${label(c.before)} → ${label(c.after)}`);
  if (c.fields.includes("amount")) parts.push(`${t("colAmount")}: ${formatMoney(c.before.amount)} → ${formatMoney(c.after.amount)}`);
  if (c.fields.includes("date")) parts.push(`${t("colDate")}: ${formatDate(c.before.date)} → ${formatDate(c.after.date)}`);
  if (c.fields.includes("owner")) parts.push(`${t("colOwner")}: ${c.before.owner} → ${c.after.owner}`);
  const text = (f: "description" | "info" | "account", head: TextKey) => {
    if (c.fields.includes(f)) parts.push(`${t(head)}: ${c.before[f] || "-"} → ${c.after[f] || "-"}`);
  };
  text("description", "colDescription");
  text("info", "colInfo");
  text("account", "colAccount");
  return parts.join(", ");
}

interface MonthChanges {
  /** Rows listed under this month: [the row to show, what changes]. */
  lines: [LedgerRow, string][];
  /** Sum per classification before and after, over the rows that change. */
  totals: Map<string, { before: number; after: number }>;
}

/** The diff's rows by month. A row that moves to another month is listed under its new month. */
function byMonth(d: LedgerDiff): Map<string, MonthChanges> {
  const out = new Map<string, MonthChanges>();
  const month = (m: string) => {
    let x = out.get(m);
    if (!x) {
      x = { lines: [], totals: new Map() };
      out.set(m, x);
    }
    return x;
  };
  const sum = (r: LedgerRow, side: "before" | "after") => {
    const totals = month(r.month).totals;
    const cur = totals.get(label(r)) ?? { before: 0, after: 0 };
    cur[side] += r.amount;
    totals.set(label(r), cur);
  };
  for (const c of d.changed) {
    month(c.after.month).lines.push([c.after, changeText(c)]);
    sum(c.before, "before");
    sum(c.after, "after");
  }
  for (const r of d.added) {
    month(r.month).lines.push([r, t("diffNewRow")]);
    sum(r, "after");
  }
  for (const r of d.removed) {
    month(r.month).lines.push([r, t("diffGoneRow")]);
    sum(r, "before");
  }
  return out;
}

const differs = (a: number, b: number) => Math.abs(a - b) > 0.005;

function monthBody(m: MonthChanges): string {
  const totals = [...m.totals.entries()].filter(([, v]) => differs(v.before, v.after)).sort(([a], [b]) => a.localeCompare(b));
  const totalsTable = totals.length
    ? html`<h4 class="small muted">${t("diffClassTotals")}</h4>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>${t("colClassification")}</th>
                <th class="num">${t("diffBefore")}</th>
                <th class="num">${t("diffAfter")}</th>
                <th class="num">${t("diffWhat")}</th>
              </tr>
            </thead>
            <tbody>
              ${raw(
                totals
                  .map(
                    ([name, v]) =>
                      html`<tr>
                        <td>${name}</td>
                        <td class="num">${formatMoney(v.before)}</td>
                        <td class="num">${formatMoney(v.after)}</td>
                        <td class="num">${formatMoney(v.after - v.before, { change: true })}</td>
                      </tr>`,
                  )
                  .join(""),
              )}
            </tbody>
          </table>
        </div>`
    : "";
  const lines = [...m.lines].sort(([a], [b]) => a.date.localeCompare(b.date) || a.rowId.localeCompare(b.rowId));
  return html`${raw(totalsTable)}
    <h4 class="small muted">${t("diffRowsHead")}</h4>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>${t("colDate")}</th>
            <th>${t("colDescription")}</th>
            <th>${t("colOwner")}</th>
            <th class="num">${t("colAmount")}</th>
            <th>${t("diffWhatChanges")}</th>
          </tr>
        </thead>
        <tbody>
          ${raw(
            lines
              .slice(0, MAX_ROWS)
              .map(
                ([r, what]) =>
                  html`<tr>
                    <td class="num c-date">${formatDate(r.date)}</td>
                    <td>${r.description}</td>
                    <td>${r.owner}</td>
                    <td class="num">${formatMoney(r.amount)}</td>
                    <td>${what}</td>
                  </tr>`,
              )
              .join(""),
          )}
        </tbody>
      </table>
    </div>
    ${raw(lines.length > MAX_ROWS ? html`<p class="small muted">${fmt("diffMoreRows", { n: lines.length - MAX_ROWS })}</p>` : "")}`;
}

/** How many rows a diff changes: added, removed and changed together. */
export function diffRowCount(d: LedgerDiff): number {
  return d.added.length + d.removed.length + d.changed.length;
}

export function renderDiff(d: LedgerDiff): string {
  const rows = diffRowCount(d);
  if (rows === 0) return html`<p class="ok-text">${t("diffNone")}</p>`;
  const months = byMonth(d);
  const names = [...months.keys()].sort();
  const delta = d.months.reduce((s, m) => s + m.amountDelta, 0);
  const deltaOf = new Map(d.months.map((m) => [m.month, m.amountDelta]));
  // a month where only texts change (no total differs) can be hidden: with many months it is noise
  const quiet = (m: string) => ![...months.get(m)!.totals.values()].some((v) => differs(v.before, v.after));
  const someQuiet = names.some(quiet) && !names.every(quiet);
  const list = names
    .map((name) => {
      const m = months.get(name)!;
      return html`<details class="diff-month ${quiet(name) ? "quiet" : ""}">
        <summary>
          <span class="mono">${name}</span>
          <span class="num">${formatCount(m.lines.length)}</span>
          <span class="num">${formatMoney(deltaOf.get(name) ?? 0, { change: true })}</span>
        </summary>
        <div class="diff-month-body">${raw(monthBody(m))}</div>
      </details>`;
    })
    .join("");
  return html`<div class="diff-months">
    <p>
      ${fmt("diffSummary", {
        months: plural(names.length, "diffMonthsOne", "diffMonths"),
        rows: plural(rows, "nRowsOne", "nRows"),
        delta: formatMoney(delta, { change: true }),
      })}
    </p>
    ${raw(
      someQuiet ? html`<label class="small check"><input type="checkbox" class="diff-only-amounts" /> ${t("diffOnlyAmounts")}</label>` : "",
    )}
    <div class="diff-head small muted">
      <span>${t("colMonth")}</span><span class="num">${t("diffRowsChange")}</span><span class="num">${t("diffAmountDelta")}</span>
    </div>
    ${raw(list)}
  </div>`;
}

interface ReviewLine {
  row: LedgerRow;
  what: string;
}

function reviewRows(lines: ReviewLine[]): string {
  const sorted = [...lines].sort((a, b) => a.row.date.localeCompare(b.row.date) || a.row.rowId.localeCompare(b.row.rowId));
  return html`<div class="review-rows">
    ${raw(
      sorted
        .slice(0, MAX_ROWS)
        .map(
          ({ row, what }) =>
            html`<div class="review-row">
              <span class="num c-date">${formatDate(row.date)}</span>
              <span>${row.description}${raw(what ? html`<span class="muted"> · ${what}</span>` : "")}</span>
              <span class="num">${formatMoney(row.amount)}</span>
            </div>`,
        )
        .join(""),
    )}
    ${raw(sorted.length > MAX_ROWS ? html`<p class="small muted">${fmt("diffMoreRows", { n: sorted.length - MAX_ROWS })}</p>` : "")}
  </div>`;
}

const size = (lines: ReviewLine[]) => lines.reduce((sum, l) => sum + Math.abs(l.row.amount), 0);

function reviewGroup(from: string, to: string, lines: ReviewLine[], body: string, cls = ""): string {
  return html`<details class="review-group ${cls}">
    <summary>
      <span>${from}</span>
      <span>${to}</span>
      <span class="num">${formatCount(lines.length)}</span>
      <span class="num">${formatMoney(size(lines))}</span>
    </summary>
    ${raw(body)}
  </details>`;
}

/**
 * A ledger diff as a review before it is accepted: the rows grouped by where their classification
 * goes (class to class, then category to category), then the rows whose classification stays.
 */
export function renderReview(d: LedgerDiff): string {
  if (diffRowCount(d) === 0) return html`<p class="muted">${t("diffNone")}</p>`;
  const sub = (r: LedgerRow) => [r.category, r.subCategory].filter(Boolean).join(" \u203a ") || "-";
  // class -> class, then category -> category
  const moves = new Map<string, { from: string; to: string; subs: Map<string, { from: string; to: string; lines: ReviewLine[] }> }>();
  const same: ReviewLine[] = [];
  // the rows whose classification stays, by which of their fields change: "Selite", "Summa, Päivä"
  const sameBy = new Map<string, ReviewLine[]>();
  const HEADS: Partial<Record<RowChange["fields"][number], TextKey>> = {
    description: "colDescription",
    info: "colInfo",
    account: "colAccount",
    amount: "colAmount",
    date: "colDate",
    owner: "colOwner",
  };
  for (const c of d.changed) {
    if (!classChanges(c)) {
      const line = { row: c.after, what: changeText(c) };
      same.push(line);
      const key = c.fields.map((f) => t(HEADS[f] ?? "colClassification")).join(", ");
      sameBy.set(key, [...(sameBy.get(key) ?? []), line]);
      continue;
    }
    const key = `${c.before.class}\u0001${c.after.class}`;
    let g = moves.get(key);
    if (!g) moves.set(key, (g = { from: c.before.class || "-", to: c.after.class || "-", subs: new Map() }));
    const subKey = `${sub(c.before)}\u0001${sub(c.after)}`;
    let x = g.subs.get(subKey);
    if (!x) g.subs.set(subKey, (x = { from: sub(c.before), to: sub(c.after), lines: [] }));
    x.lines.push({ row: c.after, what: changeText(c, false) });
  }
  const groups = [...moves.values()]
    .map((g) => ({ ...g, lines: [...g.subs.values()].flatMap((x) => x.lines) }))
    .sort((a, b) => size(b.lines) - size(a.lines));
  const moved = groups.flatMap((g) => g.lines);
  const added = d.added.map((row) => ({ row, what: "" }));
  const removed = d.removed.map((row) => ({ row, what: "" }));
  const head = moved.length
    ? html`<b>${formatMoney(size(moved))}</b> ${t("reviewMoves")}`
    : html`<b>${plural(diffRowCount(d), "nRowsOne", "nRows")}</b> ${t("reviewNoMoves")}`;
  const counts = [plural(diffRowCount(d), "nRowsOne", "nRows")];
  if (moved.length && same.length) counts.push(fmt(same.length === 1 ? "reviewSameOne" : "reviewSame", { n: formatCount(same.length) }));
  if (added.length) counts.push(fmt("reviewAdded", { n: formatCount(added.length) }));
  if (removed.length) counts.push(fmt("reviewRemoved", { n: formatCount(removed.length) }));
  return html`<div class="review">
    <p class="review-head">${raw(head)}</p>
    <p class="small muted">${counts.join(". ")}.</p>
    <div class="review-cols small muted">
      <span>${t("reviewFrom")}</span>
      <span>${t("reviewTo")}</span>
      <span class="num">${t("reviewRows")}</span>
      <span class="num">${t("colAmount")}</span>
    </div>
    ${raw(
      groups
        .map((g) =>
          reviewGroup(
            g.from,
            g.to,
            g.lines,
            [...g.subs.values()]
              .sort((a, b) => size(b.lines) - size(a.lines))
              .map((x) => reviewGroup(x.from, x.to, x.lines, reviewRows(x.lines), "sub"))
              .join(""),
          ),
        )
        .join(""),
    )}
    ${raw(
      same.length
        ? reviewGroup(
            t("reviewSameGroup"),
            "",
            same,
            [...sameBy.entries()]
              .sort((a, b) => b[1].length - a[1].length)
              .map(([what, lines]) => reviewGroup(fmt("reviewChanges", { what }), "", lines, reviewRows(lines), "sub"))
              .join(""),
          )
        : "",
    )}
    ${raw(added.length ? reviewGroup(t("reviewAddedGroup"), "", added, reviewRows(added)) : "")}
    ${raw(removed.length ? reviewGroup(t("reviewRemovedGroup"), "", removed, reviewRows(removed)) : "")}
  </div>`;
}
