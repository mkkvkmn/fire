// Pieces shared by the report pages: the filter bar, clickable numbers and number formats.
import type { Model } from "../../analytics/measures";
import type { Period } from "../../analytics/period";
import type { Drill, ReportState } from "../../app/reportState";
import { formatMoney, formatPercent } from "../../ui/format";
import { html, option, raw } from "../../ui/html";
import { t } from "../../ui/texts";

/** A month ("2026-11") as "11/2026". */
export const mmyyyy = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

/** Whole euros as the reports show them; empty for no value. */
export function eur(v: number | null, change = false): string {
  return v === null ? "" : formatMoney(v, { digits: 0, change });
}

export function pct(v: number | null, digits = 0, change = false): string {
  return v === null ? "" : formatPercent(v, { digits, change });
}

/** Period as text, `01/2024 - 12/2024`: a month is written one way on every page. */
export function periodLabel(p: Period): string {
  return p.from === p.to ? mmyyyy(p.from) : `${mmyyyy(p.from)} - ${mmyyyy(p.to)}`;
}

function drillAttr(d: Drill): string {
  return JSON.stringify(d);
}

/** A number that opens Tapahtumat with the rows behind it. */
export function num(text: string, drill: Drill | null): string {
  if (!drill || text === "") return html`${text}`;
  return html`<button type="button" class="num-link" data-drill="${drillAttr(drill)}">${text}</button>`;
}

/** Wires the report bar's member filter to the state. */
export function bindFilterBar(root: HTMLElement, state: ReportState): void {
  root.addEventListener("change", (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.dataset.rf === "owner") state.set({ owner: el.value });
  });
}

/**
 * The report bar shared by Seurantanäkymä and Tapahtumat: the period picker first (mounted by the
 * screen into [data-period]), the page's own controls, and the member filter last. `second` is an
 * optional second row for the page's own filters (Tapahtumat: search and categories).
 */
export function reportBar(state: ReportState, model: Model, middle: string, second = ""): string {
  const f = state.filters;
  return html`<section class="card report-bar" aria-label="${t("filters")}">
    <div class="filters">
      <div data-period></div>
      ${raw(middle)}
      <span class="grow"></span>
      <select class="owner" data-rf="owner" aria-label="${t("colOwner")}">
        ${raw(option("", t("allOwners"), f.owner === "") + model.owners.map((o) => option(o, o, o === f.owner)).join(""))}
      </select>
    </div>
    ${raw(second ? html`<div class="filters second">${raw(second)}</div>` : "")}
  </section>`;
}
