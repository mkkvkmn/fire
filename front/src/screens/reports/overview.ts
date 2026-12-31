// Seurantanäkymä: one report page. YHTEENVETO (key figures, income and spending, wealth, and the
// yearly comparison) and TARKEMPI ANALYYSI with three tabs: Tulot & menot, Varallisuus and FiRe.
import { fireMultiple, projectFire } from "../../analytics/fire";
import { flowTree, FLOWS, type FlowKind, type FlowNode } from "../../analytics/flows";
import {
  avg12,
  balance,
  hasInvestments,
  INVESTMENT_CATEGORIES,
  kassaVuosina,
  lastInvestmentMonth,
  menot,
  nettovarallisuus,
  saasto,
  saastoPct,
  sijoitusvarallisuus,
  snapshotMonth,
  targetProgress,
  tulot,
  type Measure,
  type Model,
  type RowFilter,
} from "../../analytics/measures";
import { addMonths, monthsBack, monthsBetween, shiftPeriod, type Period } from "../../analytics/period";
import type { ReportState } from "../../app/reportState";
import { isLocked } from "../../engine/lock";
import type { FireSettings } from "../../storage/project";
import { CHART_WIDTH, renderChart, type Series } from "../../ui/charts";
import { formatCount, formatInput, formatNumber } from "../../ui/format";
import { bindCombos, combo } from "../../ui/combo";
import { html, option, raw } from "../../ui/html";
import { parseNumber } from "../../ui/numberField";
import { icon, type IconName } from "../../ui/icons";
import { PeriodPicker, periodName } from "../../ui/periodPicker";
import { bindTabKeys, showSelectedTabs, tabButton } from "../../ui/tabs";
import { fmt, plural, t, type TextKey } from "../../ui/texts";
import { bindFilterBar, eur, mmyyyy, num, pct, periodLabel, reportBar } from "./common";
import { pickGoal, pickedGoals } from "./goalPick";

type Main = "flows" | "wealth" | "fire";
type FlowTab = "all" | "tulot" | "menot" | "osingot";
type WealthTab = "all" | "varat" | "velat";
type Grain = "month" | "quarter" | "year";

interface Bucket {
  label: string;
  axis: string;
  period: Period;
}

/** Where FiRe assumptions were kept before they moved into the project; read once as a fallback. */
const FIRE_KEY = "fire.fireInputs";

type FireForm = Required<FireSettings>;
// the return is after inflation: about 5 % is the long-run figure of the 80 % stocks, 20 % bonds portfolio the
// withdrawal rates are from (7 % would be US stocks alone)
const FIRE_DEFAULTS: FireForm = { spend: null, invest: 500, ret: 5, tax: 25, rate: 4 };
/** Inflation used only to say what the real return is as a nominal one, in the field's hint. */
const FIRE_INFLATION = 2.5;
/**
 * Withdrawal rates to pick from: the 4 % rule of thumb, then the largest first-year withdrawals that
 * lasted from every start month since 1871 with 80 % stocks and 20 % bonds (Early Retirement Now,
 * Safe Withdrawal Rate series): a 30-year and a 50-year retirement, and one that keeps the capital.
 */
const FIRE_RATES: { rate: number; label: TextKey }[] = [
  { rate: 4, label: "fireRateRule" },
  { rate: 3.64, label: "fireRate30" },
  { rate: 3.26, label: "fireRate50" },
  { rate: 2.96, label: "fireRateKeep" },
];

/**
 * Tax rates on withdrawals to pick from: Finnish capital gains tax on a sale with the presumed
 * acquisition cost (40 % of the price is deducted after 10 years of owning, else 20 %), at the 30 %
 * rate and at the 34 % rate of capital income over 30 000 euros a year.
 */
const FIRE_TAXES: { rate: number; label: TextKey }[] = [
  { rate: 18, label: "fireTaxLong" },
  { rate: 20.4, label: "fireTaxLongHigh" },
  { rate: 24, label: "fireTaxShort" },
  { rate: 27.2, label: "fireTaxShortHigh" },
];
/** The two fields with a list: the list's choices, the noun for a typed value, and the values allowed. */
const FIRE_LISTS = {
  fireRate: { key: "rate", choices: FIRE_RATES, noun: "fireRateNoun", min: 0.01, max: 100 },
  fireTax: { key: "tax", choices: FIRE_TAXES, noun: "fireTaxNoun", min: 0, max: 95 },
} as const;
type FireList = keyof typeof FIRE_LISTS;

/** "4 %", "3,64 %": a whole rate without decimals. */
const rateText = (x: number): string => pct(x / 100, Number.isInteger(x) ? 0 : Number.isInteger(Math.round(x * 100) / 10) ? 1 : 2);

/**
 * The FiRe assumptions with defaults for what is missing. A settings file can hold anything: a value that is
 * not a number (in the range its field allows, if it has one) gives the default. Spending and investing are whole euros, as
 * their fields show them, so the note under the fields computes with what the fields show.
 */
export function fireWithDefaults(own: Partial<FireSettings> | null): FireForm {
  const f = { ...FIRE_DEFAULTS, ...(own ?? {}) };
  const ok = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
  for (const { key, min, max } of Object.values(FIRE_LISTS)) if (!ok(f[key], min, max)) f[key] = FIRE_DEFAULTS[key];
  f.spend = ok(f.spend, 0, Infinity) ? Math.round(f.spend) : null;
  // investing may be negative (a monthly withdrawal); the return field has no range either
  f.invest = ok(f.invest, -Infinity, Infinity) ? Math.round(f.invest) : FIRE_DEFAULTS.invest;
  if (!ok(f.ret, -Infinity, Infinity)) f.ret = FIRE_DEFAULTS.ret;
  return f;
}

function legacyFire(): Partial<FireForm> | null {
  try {
    return JSON.parse(localStorage.getItem(FIRE_KEY) ?? "null") as Partial<FireForm> | null;
  } catch {
    return null;
  }
}

/**
 * What the Tulot, Menot and Osingot chart draws per column: the measure, and its 12-month average at
 * the column's last month. `f` narrows both to one line of the table (a category or a subcategory).
 */
export function flowValues(m: Model, periods: Period[], measure: Measure, f?: RowFilter): { now: number[]; avg: (number | null)[] } {
  return { now: periods.map((p) => measure(m, p, f)), avg: periods.map((p) => avg12(m, p.to, measure, f)) };
}

function buckets(p: Period, grain: Grain): Bucket[] {
  const out = new Map<string, Bucket>();
  for (const m of monthsBetween(p.from, p.to)) {
    const q = Math.floor((Number(m.slice(5, 7)) - 1) / 3) + 1;
    const key = grain === "year" ? m.slice(0, 4) : grain === "quarter" ? `${m.slice(0, 4)}/Q${q}` : m;
    const b = out.get(key);
    if (b) b.period.to = m;
    else
      out.set(key, {
        label: grain === "month" ? mmyyyy(m) : key,
        axis: grain === "month" ? `${m.slice(5, 7)}/${m.slice(2, 4)}` : key,
        period: { from: m, to: m },
      });
  }
  return [...out.values()];
}

/**
 * Under this earlier value (in euros) a change has no percentage. It shows as 0 € on screen, and a
 * share of almost nothing reads as noise: a debt of 0.10 € that became 12 500 € would be +12 499 900 %.
 */
export const SMALL_BASE = 1;

/**
 * The largest change percentage shown. A rise from 5 € to 12 500 € would read +249 900 %, which is
 * noise: the euro change beside it carries the real size. Bigger changes show as +999 % (or −999 %).
 */
const PCT_CAP = 9.99;

/**
 * Change as a percentage of |before|: "+6.2%" (en), "+6,2 %" (fi); empty under SMALL_BASE. A change
 * that would show as more than 999.0 % after rounding to one decimal shows as the cap with no decimal.
 */
export function pctChange(now: number, before: number): string {
  if (Math.abs(before) < SMALL_BASE) return "";
  const ratio = (now - before) / Math.abs(before);
  if (Math.round(Math.abs(ratio) * 1000) / 10 > PCT_CAP * 100) return pct(Math.sign(ratio) * PCT_CAP, 0, true);
  return pct(ratio, 1, true);
}

/** The change badge: green ("up") when the change is the good direction, red ("down") when not. */
export function deltaHtml(now: number, before: number | null, goodUp: boolean, text?: string): string {
  if (before === null) return "";
  const d = text ?? pctChange(now, before);
  if (!d) return "";
  const up = now - before >= 0;
  return html`<span class="delta ${up === goodUp ? "up" : "down"}">${d}</span>`;
}

/**
 * The change of a debt balance, the one place that owns its amount, direction, colour and percentage.
 * Debts are stored negative (net worth is the plain sum), so a debt that fell is a balance that rose:
 * the amount is shown as the debt's change ("−9 680" when the debt fell), and it is good when the
 * balance did not fall (an unchanged debt counts as good). Rows then add up to their total, also
 * when a balance is positive or crosses zero.
 */
export function debtChange(debt: number, before: number): { change: number; pct: string; good: boolean } {
  return { change: -(debt - before), pct: pctChange(-debt, -before), good: debt - before >= 0 };
}

/** The Dashboard card's debt badge, built from debtChange. */
export function debtDelta(debt: number, before: number | null): string {
  if (before === null) return "";
  const c = debtChange(debt, before);
  return c.pct ? html`<span class="delta ${c.good ? "up" : "down"}">${c.pct}</span>` : "";
}

/** Years or percentage points with one decimal. */
const nf = (v: number, change = false) => formatNumber(v, { digits: 1, change });

/** The overview's tabs and chart step, remembered in this browser (a view, not project data). */
const VIEW_KEY = "fire.overviewView";

/** Target rows in Tunnusluvut: the card has room for this many beside the four-row Varallisuus card. */
const GOAL_ROWS = 2;

function loadView(): { main?: Main; flowTab?: FlowTab; wealthTab?: WealthTab; grain?: Grain | null; goals?: string[] } {
  try {
    return (JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null") as ReturnType<typeof loadView> | null) ?? {};
  } catch {
    return {};
  }
}

/** The button that shows and hides the lines under a table line. */
function expandButton(key: string, open: boolean): string {
  const label = t(open ? "collapse" : "expand");
  return html`<button type="button" class="exp" data-exp="${key}" aria-expanded="${String(open)}" title="${label}" aria-label="${label}">
    ${open ? "−" : "+"}
  </button>`;
}

/** The chip over the chart that names the table line it shows, and ends the pick. */
function rowChip(pick: { label: string } | null): string {
  if (!pick) return "";
  return html`<button type="button" class="pill accent chip row-chip" data-rowclear title="${t("rowPickClear")}">
    ${fmt("rowPickChip", { name: pick.label })} ${raw(icon("x"))}
  </button>`;
}

/**
 * Rows with no class are in no figure of the Dashboard, so a missing rule would make spending and the
 * savings rate look complete. The line counts transactions (a shared row is one), for the chosen
 * period and member; "" when there are none. The button leads to Luokittelu, which leaves out locked
 * months (reviewData in project/service.ts): with nothing but locked rows there is no button, and
 * the line says why.
 */
export function uncategorisedNote(m: Model, p: Period, lockedThrough: string): string {
  const rows = m.rowsIn(p).filter((r) => r.class === "");
  if (rows.length === 0) return "";
  const n = new Set(rows.map((r) => r.txId)).size;
  const sum = eur(rows.reduce((s, r) => s + r.amount, 0));
  const open = rows.some((r) => !isLocked(r.month, lockedThrough));
  return html`<div class="note warn todo">
    ${raw(icon("alert"))}
    <div class="grow">
      ${plural(n, "uncategorisedNoteOne", "uncategorisedNote", { n: formatCount(n), sum })}
      ${open ? "" : plural(n, "uncategorisedLockedOne", "uncategorisedLocked")}
    </div>
    ${raw(open ? html`<a class="btn sm" href="#/import/classify">${t("categorise")}</a>` : "")}
  </div>`;
}

export class OverviewScreen {
  private readonly stored = loadView();
  private main: Main = this.stored.main ?? "flows";
  private flowTab: FlowTab = this.stored.flowTab ?? "all";
  private wealthTab: WealthTab = this.stored.wealthTab ?? "all";
  private grain: Grain | null = this.stored.grain ?? null;
  /** The targets picked for the Tunnusluvut rows, by name (used when there are more than fit). */
  private goals: string[] = this.stored.goals ?? [];
  /** The targets the card shows now, row by row: what a pick swaps against. */
  private shownGoals: string[] = [];
  private open = new Set<string>();
  private yearly = false;
  /** A chart column picked to focus the table below it; cleared when the columns change. */
  private focus: Period | null = null;
  /** What the top-left cell of the Tulot & menot table shows: the focus chip or a hint. */
  private tableLead = "";
  /** A line of the Tulot, Menot or Osingot table picked to be the only thing the chart shows. */
  private rowPick: { kind: FlowKind; key: string; label: string; filter: RowFilter } | null = null;
  /** The lines of the table drawn last, by key: what a click on a line's name picks. */
  private rowLines = new Map<string, { label: string; filter: RowFilter }>();
  /** The same for a line of the Varat or Velat table. */
  private balPick: { cls: "varat" | "velat"; key: string; label: string; filter: RowFilter } | null = null;
  private readonly picker: PeriodPicker;

  constructor(
    private readonly root: HTMLElement,
    private readonly state: ReportState,
  ) {
    this.picker = new PeriodPicker({
      first: () => this.state.model()?.firstMonth ?? "",
      last: () => this.state.model()?.lastMonth ?? "",
      onChange: (from, to) => this.state.set({ preset: "custom", custom: { from, to } }),
    });
    bindFilterBar(root, state);
    bindTabKeys(root);
    root.addEventListener("click", (e) => this.onClick(e));
    root.addEventListener("change", (e) => this.onChange(e));
    // a click in a field with a list selects its value, so typing replaces it (and does not add to "4 %")
    let fresh: HTMLInputElement | null = null;
    const rateField = (e: Event) => (e.target as HTMLElement).closest?.<HTMLInputElement>('[data-combo^="fire"] input') ?? null;
    root.addEventListener("focusin", (e) => {
      fresh = rateField(e);
      fresh?.select();
    });
    root.addEventListener("mouseup", (e) => {
      // the click that gave the focus would put the caret back and drop the selection
      if (fresh && rateField(e) === fresh) e.preventDefault();
      fresh = null;
    });
    // the withdrawal rate and the tax rate: a list of rates to pick from, or a rate typed in the field
    bindCombos(root, {
      options: (name) => {
        const list = FIRE_LISTS[name as FireList];
        const own = this.fire[list.key];
        // a rate typed earlier is in the list too, so the list never offers to add the rate in use
        const typed = list.choices.some((x) => Math.abs(x.rate - own) < 0.005) ? [] : [{ value: rateText(own), hint: t("fireRateOwn") }];
        return [...typed, ...list.choices.map((x) => ({ value: rateText(x.rate), hint: t(x.label) }))];
      },
      noun: (name) => t(FIRE_LISTS[name as FireList].noun),
      picked: (name, _el, value) => this.pickRate(name as FireList, value),
    });
    root.addEventListener(
      "toggle",
      (e) => {
        if ((e.target as HTMLElement).matches?.("details.yearly")) this.yearly = (e.target as HTMLDetailsElement).open;
      },
      true,
    );
  }

  render(): void {
    const m = this.state.model();
    const p = this.state.period();
    if (!m || !p) {
      this.root.innerHTML = html`<div class="page-head">
          <div>
            <div class="eyebrow">${t("navGroupReports")}</div>
            <h1>${t("navOverview")}</h1>
          </div>
        </div>
        <section class="card empty-state">
          <h3>${t("overviewEmptyTitle")}</h3>
          <p class="muted">${t("overviewEmptyBody")}</p>
          <a class="btn primary" href="#/import/files">${raw(icon("import"))}${t("importFilesLink")}</a>
        </section>`;
      return;
    }
    this.picker.set(p.from, p.to);
    const vsSel = html`<select data-rf="vs" aria-label="${t("comparison")}">
      ${raw((["prevYear", "target", "none"] as const).map((v) => option(v, v === "prevYear" ? this.earlierText("vsPrevYear", "vsYearsEarlier") : t(VS_LABEL[v]), this.state.filters.vs === v)).join(""))}
    </select>`;
    this.root.innerHTML = html` <div class="page-head">
        <div>
          <div class="eyebrow">${t("navGroupReports")}</div>
          <h1>${t("navOverview")}</h1>
        </div>
        <div class="filters"><button type="button" data-o="pdf" title="${t("pdfHelp")}">${raw(icon("download"))}PDF</button></div>
      </div>
      ${raw(reportBar(this.state, m, vsSel))}
      ${raw(uncategorisedNote(m, p, this.state.session.state.project?.getSettings().lockedThrough ?? ""))}
      <h2 class="section-title">${t("summaryTitle")}</h2>
      <div class="group">${raw(this.cards(m, p))}${raw(this.yearTable(m))}</div>
      <h2 class="section-title">${t("analysisTitle")}</h2>
      <section class="card analysis">
        <div class="tabs main-tabs" role="tablist">
          ${raw(this.mainTab("flows", "flows", "tabFlows"))}${raw(this.mainTab("wealth", "wealth", "tabWealth"))}${raw(this.mainTab("fire", "flame", "tabFire"))}
        </div>
        ${raw(this.main === "flows" ? this.flowsPanel(m, p) : this.main === "wealth" ? this.wealthPanel(m, p) : this.firePanel(m, p))}
      </section>`;
    this.picker.mount(this.root.querySelector<HTMLElement>("[data-period]"));
    for (const bar of this.root.querySelectorAll<HTMLElement>("[data-progress]")) bar.style.width = `${bar.dataset.progress}%`;
    showSelectedTabs(this.root);
  }

  private mainTab(id: Main, ic: IconName, label: TextKey): string {
    return tabButton({ data: "main", id, selected: this.main === id, label: t(label), before: icon(ic) });
  }

  // ---- comparison

  /**
   * How many months back the "earlier" comparison lies, for the period chosen in the bar: 12 for up
   * to a year, 24 for up to two. One number for the whole page, so a chart bar and the table that
   * a click on it opens compare with the same months.
   */
  private back(): number {
    const p = this.state.period();
    return p ? monthsBack(p) : 12;
  }

  /** A label of the earlier comparison: the "previous year" text, or the "{n} years earlier" one for a longer period. */
  private earlierText(year: TextKey, years: TextKey, vars: Record<string, string> = {}): string {
    const n = this.back() / 12;
    return n === 1 ? fmt(year, vars) : fmt(years, { ...vars, n: String(n) });
  }

  private vs(): "prevYear" | "target" | "none" {
    const v = this.state.filters.vs;
    return v === "target" && !this.state.targetModel()?.rows.length ? "prevYear" : v;
  }

  /** The comparison value of a flow measure, or null when nothing is compared. */
  private compare(m: Model, p: Period, measure: Measure, f?: RowFilter): number | null {
    const vs = this.vs();
    if (vs === "none") return null;
    if (vs === "target") return measure(this.state.targetModel()!, p, f);
    return measure(m, shiftPeriod(p, -this.back()), f);
  }

  /**
   * The targets of the period in Tunnusluvut: one row each, in the room the card has beside the
   * four-row Varallisuus card (GOAL_ROWS), so it never grows. With more targets than rows, each
   * row's name is a picker and the choice is remembered in this browser.
   */
  private goalRows(m: Model, p: Period): string {
    const tm = this.state.targetModel();
    const all = tm ? targetProgress(m, tm, p) : [];
    const line = (label: string, sub: string, value: string, extra = "") =>
      html`<div class="row goal-row">
        ${raw(icon("target"))}<span class="k">${raw(label)}<small>${raw(sub)}</small></span
        ><span class="v">${raw(value)}${raw(extra)}</span>
      </div>`;
    if (!all.length)
      return line(html`${t("goals")}`, html`${t("noGoal")}`, html`<a href="#/settings/targets" class="small">${t("setGoal")}</a>`);
    const pick = all.length > GOAL_ROWS;
    const shown = pick
      ? pickedGoals(
          this.goals,
          all.map((g) => g.name),
          GOAL_ROWS,
        )
      : all.map((g) => g.name);
    this.shownGoals = shown;
    return shown
      .map((name, i) => {
        const g = all.find((x) => x.name === name)!;
        const label = pick
          ? html`<select data-o="goalPick" data-i="${i}" class="goal-pick" aria-label="${fmt("goalPick", { n: i + 1 })}">
              ${raw(all.map((x) => option(x.name, x.name, x === g)).join(""))}
            </select>`
          : html`${g.name}`;
        const ratio = g.goal === 0 ? null : g.actual / g.goal;
        // colour only for a result: green when an income or savings target is reached, red when a
        // budget is exceeded; anything still under way stays grey
        const tone = ratio === null ? "" : g.lowerIsBetter ? (ratio > 1 ? "down" : "") : ratio >= 1 ? "up" : "";
        return line(
          label,
          html`${t(g.lowerIsBetter ? "goalBudget" : "goalTarget")}`,
          num(pct(ratio), { filter: {}, target: g.name }),
          html`<span class="delta ${tone}" title="${t(g.lowerIsBetter ? "goalLowerBetter" : "goalHigherBetter")}"
            >${raw(num(eur(Math.abs(g.actual)), { filter: {}, target: g.name }))} / ${eur(Math.abs(g.goal))}</span
          >`,
        );
      })
      .join("");
  }

  // ---- YHTEENVETO

  private cards(m: Model, p: Period): string {
    const snap = snapshotMonth(m, p) ?? p.to;
    const vs = this.vs();
    const before = vs === "none" ? null : addMonths(snap, -this.back());
    const row = (ic: IconName, label: string, sub: string, value: string, delta: string, extra = "") =>
      html`<div class="row">
        ${raw(icon(ic))}<span class="k">${label}${raw(sub ? html`<small>${sub}</small>` : "")}</span
        ><span class="v">${raw(value)}${raw(delta)}${raw(extra)}</span>
      </div>`;

    // Tunnusluvut
    const sp = saastoPct(m, p);
    const spBefore =
      vs === "none" ? null : vs === "target" ? saastoPct(this.state.targetModel()!, p) : saastoPct(m, shiftPeriod(p, -this.back()));
    const spDelta =
      sp !== null && spBefore !== null
        ? deltaHtml(sp, spBefore, true, fmt("ppUnit", { n: formatNumber((sp - spBefore) * 100, { change: true }) }))
        : "";
    const kv = kassaVuosina(m, snap);
    const kvBefore = before ? kassaVuosina(m, before) : null;
    const kvDelta = kv !== null && kvBefore !== null ? deltaHtml(kv, kvBefore, true, fmt("yearsUnit", { n: nf(kv - kvBefore, true) })) : "";
    const key = html`<section class="card kv-card hero">
      <h2>${t("cardKeyFigures")}</h2>
      <div class="kv">
        ${raw(row("piggy", t("saastoPct"), t("saastoPctSub"), pct(sp), spDelta))}
        ${raw(row("hourglass", t("kassaVuosina"), t("kassaSub"), kv === null ? "-" : fmt("yearsUnit", { n: nf(kv) }), kvDelta))}
        ${raw(this.goalRows(m, p))}
      </div>
    </section>`;

    // Tulot & menot
    const ti = tulot(m, p);
    const me = menot(m, p);
    const sa = saasto(m, p);
    const flows = html`<section class="card kv-card">
      <h2>${t("tabFlows")}</h2>
      <div class="kv">
        ${raw(row("income", t("tulot"), "", num(eur(ti), { filter: { class: "tulot" }, period: p }), deltaHtml(ti, this.compare(m, p, tulot), true)))}
        ${raw(row("spend", t("menot"), "", num(eur(me), { filter: { class: "menot" }, period: p }), deltaHtml(me, this.compare(m, p, menot), false)))}
        ${raw(row("coins", t("savedLabel"), t("savedSub"), eur(sa), deltaHtml(sa, this.compare(m, p, saasto), true)))}
      </div>
    </section>`;

    // Varallisuus
    const bal = (f: RowFilter) => [balance(m, snap, f), before ? balance(m, before, f) : null] as const;
    const [va, vaB] = bal({ class: "varat" });
    const [ve, veB] = bal({ class: "velat" });
    const net = nettovarallisuus(m, snap);
    const netB = before ? nettovarallisuus(m, before) : null;
    const inv = sijoitusvarallisuus(m, snap);
    const invB = before ? sijoitusvarallisuus(m, before) : null;
    const at = (f: RowFilter) => ({ filter: { classes: ["varat", "velat"], ...f }, period: { from: snap, to: snap } });
    const wealth = html`<section class="card kv-card">
      <h2>${t("tabWealth")}</h2>
      <div class="kv">
        ${raw(row("assets", t("varat"), fmt("atMonthEnd", { m: mmyyyy(snap) }), num(eur(va), at({ class: "varat" })), deltaHtml(va, vaB, true)))}
        ${raw(row("debt", t("velat"), "", num(eur(ve), at({ class: "velat" })), ve === 0 ? "" : debtDelta(ve, veB)))}
        ${raw(row("scale", t("nettovarallisuus"), t("netSub"), eur(net), deltaHtml(net, netB, true)))}
        ${raw(row("invest", t("sijoitusvarallisuus"), "", num(eur(inv), at({ categories: ["sijoitusvarallisuus", "sijoitusvelat"] })), deltaHtml(inv, invB, true)))}
      </div>
    </section>`;
    return html`<div class="grid g-3 sections">${raw(key)}${raw(flows)}${raw(wealth)}</div>`;
  }

  private yearTable(m: Model): string {
    const firstY = Number(m.firstMonth.slice(0, 4));
    const lastY = Number(m.lastMonth.slice(0, 4));
    const rows: string[] = [];
    for (let y = lastY; y >= firstY; y--) {
      const p = { from: `${y}-01`, to: `${y}-12` };
      const n = m.coveredMonths(p);
      const snap = snapshotMonth(m, p);
      const net = snap ? nettovarallisuus(m, snap) : null;
      // change during the year: from the end of last year, or from the first month with data
      const start =
        snapshotMonth(m, { from: `${y - 1}-01`, to: `${y - 1}-12` }) ?? monthsBetween(p.from, p.to).find((mo) => m.hasData(mo)) ?? null;
      const change = net !== null && start && start !== snap ? net - nettovarallisuus(m, start) : null;
      const me = menot(m, p);
      const kv = snap ? kassaVuosina(m, snap) : null;
      const year =
        n < 12
          ? html`${y} <span class="muted small" title="${fmt("partialYear", { n })}">· ${fmt("monthsShort", { n })}</span>`
          : html`${y}`;
      rows.push(
        html`<tr>
          <td>${raw(year)}</td>
          <td class="num">${raw(num(eur(tulot(m, p)), { filter: { class: "tulot" }, period: p }))}</td>
          <td class="num">${raw(num(eur(me), { filter: { class: "menot" }, period: p }))}</td>
          <td class="num">${n ? eur(me / n) : ""}</td>
          <td class="num">${eur(saasto(m, p))}</td>
          <td class="num">${pct(saastoPct(m, p))}</td>
          <td class="num">${net === null ? "" : eur(net)}</td>
          <td class="num ${change === null ? "" : change >= 0 ? "up" : "down"}">${change === null ? "" : eur(change, true)}</td>
          <td class="num">${snap ? eur(sijoitusvarallisuus(m, snap)) : ""}</td>
          <td class="num">${kv === null ? "" : fmt("yearsUnit", { n: nf(kv) })}</td>
        </tr>`,
      );
    }
    return html`<details class="yearly card" ${raw(this.yearly ? "open" : "")}>
      <summary>
        <span class="title">${t("yearlyTitle")}</span
        ><span class="muted small" title="${t("yearlyHelp")}">${fmt("yearlySub", { a: firstY, b: lastY })}</span>
      </summary>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>${t("year")}</th>
              <th class="num">${t("tulot")}</th>
              <th class="num">${t("menot")}</th>
              <th class="num">${t("spendPerMonth")}</th>
              <th class="num">${t("saasto")}</th>
              <th class="num">${t("saastoPct")}</th>
              <th class="num">${t("nettovarallisuus")}</th>
              <th class="num" title="${t("netChangeHelp")}">${t("netChange")}</th>
              <th class="num">${t("sijoitusvarallisuus")}</th>
              <th class="num">${t("kassaVuosina")}</th>
            </tr>
          </thead>
          <tbody>
            ${raw(rows.join(""))}
          </tbody>
        </table>
      </div>
    </details>`;
  }

  // ---- TARKEMPI ANALYYSI: Tulot & menot

  private flowsPanel(m: Model, p: Period): string {
    const grain = this.grainFor(p);
    const bs = buckets(p, grain);
    const pills = (["all", "tulot", "menot", "osingot"] as FlowTab[])
      .map((x) => tabButton({ data: "flowtab", id: x, selected: this.flowTab === x, label: t(x === "all" ? "summaryTitle" : x) }))
      .join("");
    // a picked column focuses the table on its months; the table's numbers open the rows
    const picked = this.pickedColumn(bs);
    const tp = this.focus ?? p;
    this.tableLead = this.focusLead(periodName(tp.from, tp.to), this.flowTab === "all");
    // a line picked in the table belongs to its tab: another tab has other lines
    if (this.rowPick && this.rowPick.kind !== this.flowTab) this.rowPick = null;
    const rp = this.rowPick;
    let chart: string;
    let table: string;
    if (this.flowTab === "all") {
      chart = renderChart({
        title: t("chartFlowsAll"),
        categories: bs.map((b) => b.label),
        axis: bs.map((b) => b.axis),
        width: CHART_WIDTH,
        series: [
          { name: t("tulot"), role: "tulot", kind: "bar", values: bs.map((b) => tulot(m, b.period)) },
          { name: t("menot"), role: "menot", kind: "bar", values: bs.map((b) => menot(m, b.period)) },
          { name: t("saasto"), role: "net", kind: "line", values: bs.map((b) => saasto(m, b.period)) },
          ...this.compareSeries(m, bs, t("saasto"), saasto, "line"),
        ],
        format: (v) => eur(v),
        pick: { selected: picked },
      });
      table = this.summaryTable(m, tp);
    } else {
      const kind = this.flowTab as FlowKind;
      const spec = FLOWS[kind];
      // the whole flow, or only the line picked in the table
      const name = rp ? rp.label : t(kind);
      const v = flowValues(
        m,
        bs.map((b) => b.period),
        spec.measure,
        rp?.filter,
      );
      chart = renderChart({
        title: fmt("chartFlowOne", { name: rp ? `${t(kind)}: ${rp.label}` : t(kind) }),
        categories: bs.map((b) => b.label),
        axis: bs.map((b) => b.axis),
        width: CHART_WIDTH,
        series: [
          { name, role: kind === "menot" ? "menot" : "tulot", kind: "bar", values: v.now },
          ...this.compareSeries(m, bs, name, spec.measure, "bar", rp?.filter),
          { name: t("avg12Long"), role: "net", kind: "line", values: v.avg },
        ],
        format: (v) => eur(v),
        pick: { selected: picked },
      });
      table = this.flowTable(m, tp, kind);
    }
    return html`<div class="card-bar">
        <div class="tabs pills" role="tablist">${raw(pills)}</div>
        ${raw(rowChip(rp))}
        <span class="grow"></span>
        ${raw(this.grainSwitch(grain))}
      </div>
      ${raw(chart)}
      <div class="table-wrap analysis-table">${raw(table)}</div>`;
  }

  /** The column size of the charts: the one chosen, else by the length of the period (months up to 18, quarters up to 36, then years). */
  private grainFor(p: Period): Grain {
    const months = monthsBetween(p.from, p.to).length;
    return this.grain ?? (months > 36 ? "year" : months > 18 ? "quarter" : "month");
  }

  /** The Kk, 3kk, Vuosi choice: one choice for Tulot & menot and Varallisuus. */
  private grainSwitch(grain: Grain): string {
    return html`<div class="seg sm">
      ${raw(
        (["month", "quarter", "year"] as Grain[])
          .map(
            (g) =>
              html`<button type="button" class="${g === grain ? "on" : ""}" data-grain="${g}" title="${t(GRAIN_HELP[g])}">
                ${t(GRAIN_LABEL[g])}
              </button>`,
          )
          .join(""),
      )}
    </div>`;
  }

  /** The chart column the table is focused on, or null. A focus on a column that is gone ends. */
  private pickedColumn(bs: Bucket[]): number | null {
    const f = this.focus;
    const at = f ? bs.findIndex((b) => b.period.from === f.from && b.period.to === f.to) : -1;
    if (at < 0) this.focus = null;
    return at < 0 ? null : at;
  }

  /** The table's empty top-left cell: the focus chip, or how to focus (`columnOnly`: the table's lines cannot be picked). */
  private focusLead(name: string, columnOnly: boolean): string {
    return this.focus
      ? html`<button type="button" class="pill accent chip" data-focusclear title="${t("focusClear")}">
          ${fmt("focusChip", { p: name })} ${raw(icon("x"))}
        </button>`
      : html`<span class="muted small focus-hint">${t(columnOnly ? "focusHintColumn" : "focusHint")}</span>`;
  }

  /** Focuses the table on a chart column; the same column again clears it. */
  private pickColumn(i: number): void {
    const m = this.state.model();
    const p = this.state.period();
    if (!m || !p) return;
    const b = buckets(p, this.grainFor(p))[i];
    if (!b) return;
    const same = this.focus?.from === b.period.from && this.focus?.to === b.period.to;
    this.focus = same ? null : b.period;
    this.render();
  }

  /** The chosen comparison as a chart series: a grey bar (or dashed line) per bucket. */
  private compareSeries(m: Model, bs: Bucket[], name: string, measure: Measure, kind: "bar" | "line", f?: RowFilter): Series[] {
    const vs = this.vs();
    if (vs === "none") return [];
    const tm = this.state.targetModel()!;
    const values = bs.map((b) => (vs === "target" ? measure(tm, b.period, f) : measure(m, shiftPeriod(b.period, -this.back()), f)));
    const label = vs === "target" ? fmt("seriesTarget", { name }) : this.earlierText("seriesPrevYear", "seriesYearsEarlier", { name });
    return [{ name: label, role: "vrt", kind, dash: kind === "line", values }];
  }

  private flowHead(p: Period, firstCol: string, valueCol: string): string {
    const vs = this.vs();
    const cmp =
      vs === "none"
        ? ""
        : html`<th colspan="2" title="${t("comparison")}">
            ${vs === "target" ? t("vsTargetGroup") : fmt("vsPeriodGroup", { period: periodLabel(shiftPeriod(p, -this.back())) })}
          </th>`;
    const cmpCols =
      vs === "none"
        ? ""
        : html`<th class="num">${vs === "target" ? t("targetCol") : this.earlierText("prevYearCol", "yearsEarlierCol")}</th>
            <th class="num">${t("change")}</th>`;
    return html`<thead>
      <tr class="grp">
        <th class="lead">${raw(this.tableLead)}</th>
        <th colspan="2">${t("selectedPeriod")}</th>
        ${raw(cmp)}
        <th colspan="3" title="${t("avg12Help")}">${t("avg12Long")}</th>
      </tr>
      <tr>
        <th>${firstCol}</th>
        <th class="num sorted">${valueCol}</th>
        <th class="num">%</th>
        ${raw(cmpCols)}
        <th class="num">${mmyyyy(p.to)}</th>
        <th class="num">${mmyyyy(addMonths(p.to, -12))}</th>
        <th class="num">${t("change")}</th>
      </tr>
    </thead>`;
  }

  private flowCells(
    m: Model,
    p: Period,
    measure: Measure,
    f: RowFilter | undefined,
    amount: number,
    share: number | null,
    goodUp: boolean,
    drillF: RowFilter | null,
  ): string {
    const before = this.compare(m, p, measure, f);
    const a12 = avg12(m, p.to, measure, f);
    const a12b = avg12(m, addMonths(p.to, -12), measure, f);
    const cls = (now: number, b: number | null) => (b === null || now === b ? "" : now - b > 0 === goodUp ? "up" : "down");
    const cmp =
      before === null
        ? ""
        : html`<td class="num">${eur(before)}</td>
            <td class="num ${cls(amount, before)}">${pctChange(amount, before)}</td>`;
    return html`<td class="num">${raw(drillF ? num(eur(amount), { filter: drillF, period: p }) : eur(amount))}</td>
      <td class="num">${pct(share)}</td>
      ${raw(cmp)}
      <td class="num">${eur(a12)}</td>
      <td class="num">${eur(a12b)}</td>
      <td class="num ${a12 === null || a12b === null ? "" : cls(a12, a12b)}">
        ${a12 === null || a12b === null ? "" : pctChange(a12, a12b)}
      </td>`;
  }

  private summaryTable(m: Model, p: Period): string {
    const ti = tulot(m, p);
    const line = (label: string, measure: Measure, goodUp: boolean, f: RowFilter | null) => {
      const v = measure(m, p);
      return html`<tr>
        <td><span class="exp-ph"></span>${label}</td>
        ${raw(this.flowCells(m, p, measure, undefined, v, ti === 0 ? null : v / ti, goodUp, f))}
      </tr>`;
    };
    const sp = saastoPct(m, p);
    const vs = this.vs();
    const spB =
      vs === "none" ? null : vs === "target" ? saastoPct(this.state.targetModel()!, p) : saastoPct(m, shiftPeriod(p, -this.back()));
    const spCells =
      vs === "none"
        ? ""
        : html`<td class="num">${pct(spB)}</td>
            <td class="num ${sp !== null && spB !== null && sp >= spB ? "up" : "down"}">
              ${sp !== null && spB !== null ? fmt("ppUnit", { n: nf((sp - spB) * 100, true) }) : ""}
            </td>`;
    return html`<table class="detail wide flow">
      ${raw(this.flowHead(p, t("colItem"), t("colSum")))}
      <tbody>
        ${raw(line(t("tulot"), tulot, true, { class: "tulot" }))} ${raw(line(t("menot"), menot, false, { class: "menot" }))}
        ${raw(line(t("saasto"), saasto, true, null))}
        <tr class="total">
          <td>${t("saastoPct")}</td>
          <td class="num"></td>
          <td class="num">${pct(sp)}</td>
          ${raw(spCells)}
          <td class="num"></td>
          <td class="num"></td>
          <td class="num"></td>
        </tr>
      </tbody>
    </table>`;
  }

  private flowTable(m: Model, p: Period, kind: FlowKind): string {
    const spec = FLOWS[kind];
    // a line with nothing in the period still shows when the comparison is the year before and it has rows there:
    // the comparison column then adds up to its total, and a source whose name changed is seen under both names
    const prevYear = this.vs() === "prevYear";
    const shown = (n: FlowNode) => !n.inactive || (prevYear && !n.inactiveLastYear);
    const nodes = flowTree(m, kind, p, this.back()).filter(shown);
    const total = spec.measure(m, p);
    const goodUp = kind !== "menot";
    const rows: string[] = [];
    this.rowLines.clear();
    const walk = (list: FlowNode[], depth: number, path: string) => {
      for (const n of list) {
        const key = `${kind}${path}/${n.label}`;
        const kids = n.children.filter(shown);
        const open = this.open.has(key);
        const exp = kids.length ? expandButton(key, open) : html`<span class="exp-ph"></span>`;
        const share = total === 0 ? null : n.amount / total;
        const own = Object.fromEntries(Object.entries(n.filter).filter(([k]) => !(k in spec.base))) as RowFilter;
        // the name shows the line alone in the chart: "asuminen", or "asuminen › sähkö" for a line under another
        const label = [...path.split("/").filter(Boolean), n.label || t("unnamed")].join(" › ");
        this.rowLines.set(key, { label, filter: own });
        const on = this.rowPick?.key === key;
        rows.push(
          html`<tr class="${depth > 0 ? "sub" : ""} depth-${depth} ${on ? "picked" : ""}">
            <td>
              ${raw(exp)}<button
                type="button"
                class="row-pick"
                data-rowpick="${key}"
                aria-pressed="${String(on)}"
                title="${t(on ? "rowPickClear" : "rowPickTitle")}"
              >
                ${n.label || t("unnamed")}
              </button>
            </td>
            ${raw(this.flowCells(n.model, p, spec.measure, own, n.amount, share, goodUp, n.filter))}
          </tr>`,
        );
        if (open) walk(kids, depth + 1, `${path}/${n.label}`);
      }
    };
    walk(nodes, 0, "");
    const totalRow = html`<tr class="total">
      <td>${fmt("totalOf", { name: t(kind) })}</td>
      ${raw(this.flowCells(m, p, spec.measure, undefined, total, total === 0 ? null : 1, goodUp, spec.base))}
    </tr>`;
    return html`<table class="detail wide flow">
      ${raw(this.flowHead(p, t(kind === "osingot" ? "colSource" : "colCategory"), t(kind)))}
      <tbody>
        ${raw(rows.join(""))}${raw(totalRow)}
      </tbody>
    </table>`;
  }

  // ---- TARKEMPI ANALYYSI: Varallisuus

  private wealthPanel(m: Model, p: Period): string {
    // a balance is a level, not a sum: a quarter or a year shows the balance at its last month with data
    const grain = this.grainFor(p);
    const bs = buckets(p, grain);
    const months = bs.map(
      (b) =>
        monthsBetween(b.period.from, b.period.to)
          .reverse()
          .find((mo) => m.hasData(mo)) ?? b.period.to,
    );
    // a picked column moves the table to that column's month, as in Tulot & menot
    const picked = this.pickedColumn(bs);
    const snap = picked === null ? (snapshotMonth(m, p) ?? p.to) : months[picked]!;
    const before = this.vs() === "none" ? null : addMonths(snap, -this.back());
    this.tableLead = this.focusLead(mmyyyy(snap), this.wealthTab === "all");
    const has = months.map((mo) => m.hasData(mo));
    const pills = (["all", "varat", "velat"] as WealthTab[])
      .map((x) => tabButton({ data: "wealthtab", id: x, selected: this.wealthTab === x, label: t(x === "all" ? "summaryTitle" : x) }))
      .join("");
    const base = {
      // a quarter or a year names the month its balance is from
      categories: bs.map((b, i) => (grain === "month" ? b.label : `${b.label} (${mmyyyy(months[i]!)})`)),
      axis: bs.map((b) => b.axis),
      width: CHART_WIDTH,
      format: (v: number) => eur(v),
    };
    const val = (f: RowFilter) => months.map((mo, i) => (has[i] ? balance(m, mo, f) : null));
    /** The same balance a year (or as many years as `back` says) earlier, when a comparison is chosen (balances have no targets). */
    const ago = (fn: (mo: string) => number) =>
      months.map((mo) => {
        const b = addMonths(mo, -this.back());
        return m.hasData(b) ? fn(b) : null;
      });
    // varat split into investments and the rest, stacked
    const inv = val({ class: "varat", categories: INVESTMENT_CATEGORIES });
    const other = val({ class: "varat" }).map((v, i) => (v === null ? null : v - (inv[i] ?? 0)));
    // a line picked in the table belongs to its tab
    if (this.balPick && this.balPick.cls !== this.wealthTab) this.balPick = null;
    const bp = this.balPick;
    let chart: string;
    if (this.wealthTab === "all") {
      chart = renderChart({
        ...base,
        title: t(grain === "month" ? "chartWealthAll" : "chartWealthAllEnd"),
        stackTotals: { varat: t("varatTotal") },
        series: [
          { name: t("sijoitukset"), role: "sij", kind: "bar", stack: "varat", values: inv },
          { name: t("muutVarat"), role: "inv", kind: "bar", stack: "varat", values: other },
          { name: t("velat"), role: "velat", kind: "bar", values: val({ class: "velat" }) },
          {
            name: t("nettovarallisuus"),
            role: "net",
            kind: "line",
            values: months.map((mo, i) => (has[i] ? nettovarallisuus(m, mo) : null)),
          },
          ...(before
            ? [
                {
                  name: this.earlierText("seriesYearAgo", "seriesYearsEarlier", { name: t("nettovarallisuus") }),
                  role: "vrt" as const,
                  kind: "line" as const,
                  dash: true,
                  values: ago((mo) => nettovarallisuus(m, mo)),
                },
              ]
            : []),
        ],
        pick: { selected: picked },
      });
    } else {
      const cls = this.wealthTab;
      // the whole class, or only the line picked in the table
      const one = bp ? { class: cls, ...bp.filter } : { class: cls };
      const series: Series[] = bp
        ? [{ name: bp.label, role: cls === "varat" ? "inv" : "velat", kind: "bar", values: val(one) }]
        : cls === "varat"
          ? [
              { name: t("sijoitukset"), role: "sij", kind: "bar", stack: "varat", values: inv },
              { name: t("muutVarat"), role: "inv", kind: "bar", stack: "varat", values: other },
            ]
          : [{ name: t(cls), role: "velat", kind: "bar", values: val({ class: cls }) }];
      if (before)
        series.push({
          name: this.earlierText("seriesYearAgo", "seriesYearsEarlier", { name: bp ? bp.label : t(cls) }),
          role: "vrt",
          kind: "bar",
          values: ago((mo) => balance(m, mo, one)),
        });
      chart = renderChart({
        ...base,
        title: fmt(grain === "month" ? "chartBalanceOne" : "chartBalanceOneEnd", { name: bp ? `${t(cls)}: ${bp.label}` : t(cls) }),
        stackTotals: { varat: t("varatTotal") },
        series,
        pick: { selected: picked },
      });
    }
    return html`<div class="card-bar">
        <div class="tabs pills" role="tablist">${raw(pills)}</div>
        ${raw(rowChip(bp))}
        <span class="grow"></span><span class="small muted">${t(grain === "month" ? "balanceAtMonthEnd" : "balanceAtPeriodEnd")}</span>
        ${raw(this.grainSwitch(grain))}
      </div>
      ${raw(chart)}
      <div class="table-wrap analysis-table">${raw(this.balanceTable(m, snap, before))}</div>`;
  }

  private balLines = new Map<string, { label: string; filter: RowFilter }>();

  private balanceTable(m: Model, snap: string, before: string | null): string {
    const head = html`<thead>
      <tr class="grp">
        <th class="lead">${raw(this.tableLead)}</th>
        <th colspan="2">${fmt("atEndOf", { m: mmyyyy(snap) })}</th>
        ${raw(before ? html`<th colspan="3">${t("comparison")}</th>` : "")}
      </tr>
      <tr>
        <th>${t("colCategory")}</th>
        <th class="num sorted">${t("colBalance")}</th>
        <th class="num">%</th>
        ${raw(
          before
            ? html`<th class="num">${mmyyyy(before)}</th>
                <th class="num">${t("changeEur")}</th>
                <th class="num">${t("changePct")}</th>`
            : "",
        )}
      </tr>
    </thead>`;
    const drill = (mo: string, f: RowFilter) => ({ filter: { classes: ["varat", "velat"], ...f }, period: { from: mo, to: mo } });
    this.balLines.clear();
    const line = (
      label: string,
      f: RowFilter,
      share: number | null,
      cls = "",
      exp = "",
      sumFn?: (mo: string) => number,
      pick?: { key: string; label: string },
    ) => {
      const now = sumFn ? sumFn(snap) : balance(m, snap, f);
      const b = before === null ? null : sumFn ? sumFn(before) : balance(m, before, f);
      // debts are stored negative: their change comes from debtChange, as on the Dashboard card
      const debt = f.class === "velat" && b !== null ? debtChange(now, b) : null;
      const ch = b === null ? null : debt ? debt.change : now - b;
      const good = ch === null ? "" : (debt ? debt.good : ch >= 0) ? "up" : "down";
      const on = pick !== undefined && this.balPick?.key === pick.key;
      if (pick) {
        const { class: _c, ...own } = f;
        this.balLines.set(pick.key, { label: pick.label, filter: own });
      }
      const name = pick
        ? html`<button
            type="button"
            class="row-pick"
            data-rowpick="${pick.key}"
            aria-pressed="${String(on)}"
            title="${t(on ? "rowPickClear" : "rowPickTitle")}"
          >
            ${label}
          </button>`
        : html`<span>${label}</span>`;
      return html`<tr class="${cls} ${on ? "picked" : ""}">
        <td>${raw(exp || '<span class="exp-ph"></span>')}${raw(name)}</td>
        <td class="num">${raw(num(eur(now), sumFn ? null : drill(snap, f)))}</td>
        <td class="num">${pct(share)}</td>
        ${raw(
          b === null
            ? ""
            : html`<td class="num">${eur(b)}</td>
                <td class="num ${good}">${eur(ch!, true)}</td>
                <td class="num ${good}">${debt ? debt.pct : pctChange(now, b)}</td>`,
        )}
      </tr>`;
    };
    if (this.wealthTab === "all") {
      return html`<table class="detail wide picks">
        ${raw(head)}
        <tbody>
          ${raw(line(t("varat"), { class: "varat" }, null))}${raw(line(t("velat"), { class: "velat" }, null))}
          ${raw(line(t("sijoitusvarallisuus"), {}, null, "", "", (mo) => sijoitusvarallisuus(m, mo)))}
          ${raw(line(t("nettovarallisuus"), {}, null, "total", "", (mo) => nettovarallisuus(m, mo)))}
        </tbody>
      </table>`;
    }
    const cls = this.wealthTab;
    const total = balance(m, snap, { class: cls });
    const rows = m
      .rowsIn({ from: snap, to: snap }, { class: cls })
      .concat(before ? m.rowsIn({ from: before, to: before }, { class: cls }) : []);
    const cats = new Map<string, Set<string>>();
    for (const r of rows) {
      const c = r.category.toLowerCase();
      if (!cats.has(c)) cats.set(c, new Set());
      if (r.subCategory) cats.get(c)!.add(r.subCategory.toLowerCase());
    }
    const body: string[] = [];
    for (const [c, subs] of [...cats.entries()].sort(
      (a, b) => Math.abs(balance(m, snap, { class: cls, category: b[0] })) - Math.abs(balance(m, snap, { class: cls, category: a[0] })),
    )) {
      const key = `bal/${cls}/${c}`;
      const open = this.open.has(key);
      const exp = subs.size > 1 ? expandButton(key, open) : "";
      const v = balance(m, snap, { class: cls, category: c });
      const cName = c || t("unnamed");
      body.push(
        line(cName, { class: cls, category: c }, total === 0 ? null : v / total, "", exp, undefined, { key: `pick/${key}`, label: cName }),
      );
      if (open)
        for (const s of [...subs].sort())
          body.push(
            line(
              s,
              { class: cls, category: c, subCategory: s },
              total === 0 ? null : balance(m, snap, { class: cls, category: c, subCategory: s }) / total,
              "sub",
              "",
              undefined,
              { key: `pick/${key}/${s}`, label: `${cName} › ${s}` },
            ),
          );
    }
    body.push(line(fmt("totalOf", { name: t(cls) }), { class: cls }, total === 0 ? null : 1, "total"));
    return html`<table class="detail wide picks">
      ${raw(head)}
      <tbody>
        ${raw(body.join(""))}
      </tbody>
    </table>`;
  }

  // ---- TARKEMPI ANALYYSI: FiRe

  /** The FiRe assumptions: the project's, else the ones this browser kept before, else defaults. */
  private get fire(): FireForm {
    const own = this.state.session.state.project?.getSettings().fire ?? legacyFire();
    return fireWithDefaults(own);
  }

  private firePanel(m: Model, p: Period): string {
    // investments from the latest month they are known
    const last = lastInvestmentMonth(m) ?? m.lastMonth;
    // the same 12-month average the Menot table shows for the chosen period
    const spendMonth = p.to;
    const cut = last < spendMonth;
    const spendData = avg12(m, spendMonth, menot) ?? 0;
    const f = this.fire;
    const spend = f.spend ?? Math.round(spendData);
    const start = sijoitusvarallisuus(m, last);
    const r = projectFire({
      spendMonthly: spend,
      investMonthly: f.invest,
      returnRate: f.ret / 100,
      taxRate: f.tax / 100,
      withdrawRate: f.rate / 100,
      start,
      startMonth: last,
    });
    const kv = kassaVuosina(m, last);
    // how many times a year's spending the withdrawal rate asks for: 25 at 4 %
    const multiple = fireMultiple(f.rate / 100);
    const targetYears = multiple / (1 - Math.min(f.tax, 95) / 100);
    // "25", not "25,0": a whole number shows without decimals
    const multipleText = Number.isInteger(Math.round(multiple * 10) / 10) ? String(Math.round(multiple)) : nf(multiple);
    const input = (key: keyof FireForm, label: string, value: number, unit: string, hint: string, mode = "decimal", extra = "") =>
      html`<label class="field"
        >${label}<span class="pct ${extra ? "has-reset" : ""}"
          ><input
            data-fire="${key}"
            value="${formatInput(value, key === "spend" || key === "invest" ? 0 : key === "rate" ? 2 : 1)}"
            inputmode="${mode}"
          />${raw(extra)}<span>${unit}</span></span
        >${raw(hint)}</label
      >`;
    // only spending has a value from the data to go back to: the eraser sits in its field
    const spendHint =
      f.spend === null
        ? html`<small>${fmt("fireSpendFromMonth", { m: mmyyyy(spendMonth) })}</small>`
        : html`<small>${fmt("fireSpendOwnVs", { v: eur(Math.round(spendData)), m: mmyyyy(spendMonth) })}</small>`;
    const spendReset =
      f.spend === null
        ? ""
        : html`<button
            type="button"
            class="ghost icon-only field-reset"
            data-o="fireReset"
            title="${t("fireReset")}"
            aria-label="${t("fireReset")}"
          >
            ${raw(icon("eraser"))}
          </button>`;
    const date = r.month
      ? html`<b>${mmyyyy(r.month)}</b
          ><span class="small muted"
            >${r.months === 0 ? t("fireReached") : fmt("fireIn", { y: Math.floor(r.months! / 12), m: r.months! % 12 })}</span
          >`
      : html`<b>-</b><span class="small muted">${t("fireNever")}</span>`;

    // chart 1: year-end investments, actual then forecast, with the target line
    const firstY = Number(m.firstMonth.slice(0, 4));
    const lastY = Number(last.slice(0, 4));
    const actualYears: { year: number; value: number }[] = [];
    for (let y = firstY; y <= lastY; y++) {
      const snap = [...monthsBetween(`${y}-01`, `${y}-12`)].reverse().find((mo) => mo <= last && hasInvestments(m, mo));
      if (snap) actualYears.push({ year: y, value: sijoitusvarallisuus(m, snap) });
    }
    const forecast = r.years.filter((x) => x.year > lastY);
    const labels = [...actualYears.map((x) => String(x.year)), ...forecast.map((x) => String(x.year))];
    const fireIdx = r.month ? labels.indexOf(r.month.slice(0, 4)) : -1;
    const chart1 = renderChart({
      title: t("fireChart1"),
      caption: false,
      categories: labels,
      width: CHART_WIDTH,
      height: 280,
      overlay: true,
      series: [
        { name: t("fireActual"), role: "net", kind: "bar", values: [...actualYears.map((x) => x.value), ...forecast.map(() => null)] },
        {
          name: t("fireForecast"),
          role: "forecast",
          kind: "bar",
          values: [...actualYears.map(() => null), ...forecast.map((x) => x.value)],
        },
        {
          // one level: the target of today's assumptions. What each past year's spending would
          // have asked for is in the second chart, as years of spending covered.
          name: t("fireTarget"),
          role: "tulot",
          kind: "line",
          dash: true,
          dots: false,
          values: labels.map(() => r.target),
        },
      ],
      format: (v) => eur(v),
      marker: fireIdx >= 0 ? { index: fireIdx, label: `FiRe ${mmyyyy(r.month!)}` } : undefined,
    });
    // chart 2: per year, spending's 12-month average and the years of spending covered, at year end
    const years: { year: number; spend: number | null; kassa: number | null }[] = [];
    for (let y = firstY; y <= Number(spendMonth.slice(0, 4)); y++) {
      const ms = [...monthsBetween(`${y}-01`, `${y}-12`)].reverse();
      const sm = ms.find((mo) => mo <= spendMonth && m.hasData(mo));
      const im = ms.find((mo) => mo <= last && hasInvestments(m, mo));
      if (sm || im) years.push({ year: y, spend: sm ? avg12(m, sm, menot) : null, kassa: im ? kassaVuosina(m, im) : null });
    }
    const chart2 = renderChart({
      title: t("fireChart2"),
      caption: false,
      categories: years.map((x) => String(x.year)),
      width: CHART_WIDTH,
      height: 240,
      series: [
        { name: t("fireSpendAvg"), role: "menot", kind: "bar", values: years.map((x) => x.spend) },
        { name: t("kassaVuosina"), role: "net", kind: "line", axis: "right", values: years.map((x) => x.kassa) },
      ],
      format: (v) => eur(v),
      formatRight: (v) => fmt("yearsUnit", { n: nf(v) }),
    });
    const share = r.target === 0 ? null : start / r.target;
    return html` <div class="fire-answer">
        <div class="fire-date"><span class="small muted">${t("fireDateLabel")}</span>${raw(date)}</div>
        <div class="fire-gap">
          <div class="fire-gap-ends">
            <div><span class="small muted">${t("fireNow")}</span><b>${eur(start)}</b></div>
            <div class="end"><span class="small muted">${t("fireTarget")}</span><b>${eur(r.target)}</b></div>
          </div>
          <svg class="fire-meter" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
            <rect width="100" height="4"></rect>
            <rect class="on" width="${Math.round(Math.min(Math.max(share ?? 0, 0), 1) * 1000) / 10}" height="4"></rect>
          </svg>
          <span class="small muted">${fmt("fireShare", { p: pct(share, 1) })}</span>
        </div>
      </div>
      <h3 class="fire-h">${t("fireAssumptions")}</h3>
      <div class="fire-inputs">
        ${raw(input("spend", t("fireSpend"), spend, "€", spendHint, "numeric", spendReset))}
        ${raw(input("invest", t("fireInvest"), f.invest, "€", "", "numeric"))}
        ${raw(input("ret", t("fireReturn"), f.ret, "%", html`<small>${fmt("fireReturnHint", { n: rateText(Math.round((f.ret + FIRE_INFLATION) * 10) / 10) })}</small>`))}
        <label class="field">
          ${t("fireTax")}${raw(combo("fireTax", rateText(f.tax), { label: t("fireTax"), attrs: 'inputmode="decimal"' }))}
          <small>${t("fireTaxHint")}</small>
        </label>
        <label class="field">
          ${t("fireRate")}${raw(combo("fireRate", rateText(f.rate), { label: t("fireRate"), attrs: 'inputmode="decimal"' }))}
          <small>${t("fireRateHint")}</small>
        </label>
      </div>
      <p class="small muted fire-sum">
        ${fmt("fireSum", { spend: eur(spend * 12), tax: rateText(f.tax), rate: rateText(f.rate), x: multipleText, target: eur(r.target) })}
      </p>
      ${raw(
        cut
          ? html`<div class="note small">
              ${raw(icon("info"))}
              <div>${fmt("fireFrom", { m: mmyyyy(last), s: mmyyyy(spendMonth) })}</div>
            </div>`
          : "",
      )}
      <h3 class="fire-h">${t("fireChart1")}</h3>
      ${raw(chart1)}
      <p class="small muted fire-note">${t("fireNote")} ${r.months ? t("fireNoteEnd") : ""} ${t("fireRatesHint")} ${t("fireTaxesHint")}</p>
      <h3 class="fire-h">${t("fireChart2")}</h3>
      <p class="fire-years">
        ${raw(
          kv === null
            ? ""
            : html`<span
                >${raw(
                  fmt("fireYearsNow", {
                    n: html`<b>${fmt("yearsUnit", { n: nf(kv) })}</b>`,
                    goal: fmt("yearsUnit", { n: nf(targetYears) }),
                  }),
                )}</span
              >`,
        )}
        <span class="small muted">${t("kassaVuosinaHelp")}</span>
      </p>
      ${raw(chart2)}`;
  }

  // ---- events

  private onClick(e: Event): void {
    const el = e.target as HTMLElement;
    const pick = (el as Element).closest?.("[data-pick]");
    if (pick) {
      this.pickColumn(Number(pick.getAttribute("data-pick")));
      return;
    }
    const b = el.closest<HTMLButtonElement>("button");
    if (!b) return;
    if (b.dataset.rowclear !== undefined || b.dataset.rowpick !== undefined) {
      // the name of a table line: the chart shows that line alone; the same name, or the chip, shows all again
      const key = b.dataset.rowpick;
      if (this.main === "wealth") {
        const line = key === undefined ? undefined : this.balLines.get(key);
        this.balPick =
          line && key !== undefined && this.balPick?.key !== key && this.wealthTab !== "all"
            ? { cls: this.wealthTab, key, label: line.label, filter: line.filter }
            : null;
      } else {
        const line = key === undefined ? undefined : this.rowLines.get(key);
        this.rowPick =
          line && key !== undefined && this.rowPick?.key !== key && this.flowTab !== "all"
            ? { kind: this.flowTab, key, label: line.label, filter: line.filter }
            : null;
      }
      this.render();
      // the page was drawn again: the focus goes back to the name, or to the tab strip when the chip is gone
      const back =
        key === undefined ? null : [...this.root.querySelectorAll<HTMLElement>("[data-rowpick]")].find((x) => x.dataset.rowpick === key);
      (
        back ?? this.root.querySelector<HTMLElement>('[data-flowtab][aria-selected="true"], [data-wealthtab][aria-selected="true"]')
      )?.focus();
      return;
    }
    if (b.dataset.focusclear !== undefined) {
      this.focus = null;
      this.render();
      return;
    }
    if (b.dataset.main) {
      this.main = b.dataset.main as Main;
      this.render();
    } else if (b.dataset.flowtab) {
      this.flowTab = b.dataset.flowtab as FlowTab;
      this.render();
    } else if (b.dataset.wealthtab) {
      this.wealthTab = b.dataset.wealthtab as WealthTab;
      this.render();
    } else if (b.dataset.grain) {
      this.grain = b.dataset.grain as Grain;
      this.render();
    }
    if (b.dataset.main || b.dataset.flowtab || b.dataset.wealthtab || b.dataset.grain) {
      this.saveView();
    } else if (b.dataset.exp) {
      const k = b.dataset.exp;
      if (this.open.has(k)) this.open.delete(k);
      else this.open.add(k);
      this.render();
    } else if (b.dataset.o === "pdf") {
      window.print();
    } else if (b.dataset.o === "fireReset") {
      this.saveFire({ ...this.fire, spend: null });
    }
  }

  /** Another project is shown, or none: the picked targets are names from the old one, and leave this browser. */
  projectChanged(): void {
    this.goals = [];
    this.saveView();
  }

  private saveView(): void {
    try {
      localStorage.setItem(
        VIEW_KEY,
        JSON.stringify({ main: this.main, flowTab: this.flowTab, wealthTab: this.wealthTab, grain: this.grain, goals: this.goals }),
      );
    } catch {
      // the choices just reset on reload
    }
  }

  private onChange(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    if (el.dataset.o === "goalPick") {
      // picking a target shown in the other row swaps the two
      this.goals = pickGoal(this.shownGoals, Number(el.dataset.i), el.value);
      this.saveView();
      this.render();
      return;
    }
    if (el.dataset.rf === "vs") {
      this.state.set({ vs: el.value as "prevYear" | "target" | "none" });
      return;
    }
    const key = el.dataset.fire as keyof FireForm | undefined;
    if (!key) return;
    const v = parseNumber(el.value);
    if (!Number.isFinite(v)) return;
    this.saveFire({ ...this.fire, [key]: v });
  }

  /** A rate picked from a list or typed ("3,5", "3,5 %"). Anything that is not a rate puts the old one back. */
  private pickRate(name: FireList, text: string): void {
    const { key, min, max } = FIRE_LISTS[name];
    const v = parseNumber(text.replace(/[%\s]/g, ""));
    if (Number.isFinite(v) && v >= min && v <= max) {
      if (Math.abs(v - this.fire[key]) > 1e-9) this.saveFire({ ...this.fire, [key]: v });
      else if (text !== rateText(v)) this.render();
    } else this.render();
  }

  /** Stores the assumptions in the project (null = defaults); the change re-renders the page. */
  private saveFire(f: FireForm | null): void {
    try {
      localStorage.removeItem(FIRE_KEY);
    } catch {
      // nothing kept in this browser
    }
    this.state.session.change((p) => p.setSettings({ fire: f }));
  }
}

const VS_LABEL: Record<"prevYear" | "target" | "none", TextKey> = { prevYear: "vsPrevYear", target: "vsTarget", none: "vsNone" };
const GRAIN_LABEL: Record<Grain, TextKey> = { month: "grainMonth", quarter: "grainQuarter", year: "grainYear" };
const GRAIN_HELP: Record<Grain, TextKey> = { month: "grainMonthHelp", quarter: "grainQuarterHelp", year: "grainYearHelp" };
