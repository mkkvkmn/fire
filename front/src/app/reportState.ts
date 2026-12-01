// Shared state of the report pages: the filter bar (owner, period, comparison), the
// report model cached per project revision, and click-through into Tapahtumat.
import { Model, targetMatches, type RowFilter } from "../analytics/measures";
import { compileRules, decidedTransactions } from "../engine/categorize";
import type { LedgerRow } from "../engine/types";
import { latestMonth, PRESETS, resolvePeriod, type Period, type Preset } from "../analytics/period";
import type { Session } from "./session";

export interface ReportFilters {
  /** "" = every owner. */
  owner: string;
  preset: Preset;
  custom: Period;
  /** What the report compares with: the same period a year earlier, the targets, or nothing. */
  vs: "prevYear" | "target" | "none";
}

/** What Tapahtumat shows after a click on a number. */
export interface Drill {
  filter: RowFilter;
  /** The rows' period; without one, the period chosen in the picker (it stays as it is). */
  period?: Period;
  rowType?: "Actual" | "Target";
  /** A target's name: the rows that target covers (its lines' owners, classes and months). */
  target?: string;
  /** A rule's id: the rows that rule decides (from Asetukset › Luokittelusäännöt). */
  rule?: string;
}

const KEY = "fire.reportFilters";

function load(): ReportFilters {
  const base: ReportFilters = {
    owner: "",
    preset: "thisYear",
    custom: { from: "", to: "" },
    vs: "prevYear",
  };
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<ReportFilters> | null;
    return v ? { ...base, ...v } : base;
  } catch {
    return base;
  }
}

type View = Pick<ReportFilters, "owner" | "custom"> & { preset: string; vs?: string };
const sameView = (a: View, b: View): boolean =>
  a.owner === b.owner && a.preset === b.preset && a.custom.from === b.custom.from && a.custom.to === b.custom.to && a.vs === b.vs;
const VS: ReportFilters["vs"][] = ["prevYear", "target", "none"];

export class ReportState {
  filters: ReportFilters = load();
  drill: Drill | null = null;
  private cache: { revision: number; owner: string; model: Model; targets: Model } | null = null;
  private listeners: (() => void)[] = [];

  constructor(readonly session: Session) {}

  /**
   * Another project is shown. It brings the member, the period and the comparison it was last looked at with
   * (stored in the project, so they follow the file to another browser). A project that has none:
   * `fresh` (opened, created, the sample) starts with no member, no custom period and no
   * click-through from the old one; the working copy restored after a page load keeps what this
   * browser stored. Called by main.ts next to flow.reset().
   */
  projectChanged(fresh: boolean): void {
    if (fresh) this.drill = null;
    const v = this.normalised(this.session.state?.project?.getSettings().reportView);
    const view = v
      ? {
          owner: v.owner,
          preset: (PRESETS as string[]).includes(v.preset) ? (v.preset as Preset) : this.filters.preset,
          custom: v.custom,
          vs: VS.find((x) => x === v.vs) ?? this.filters.vs,
        }
      : fresh
        ? { owner: "", preset: this.filters.preset, custom: { from: "", to: "" }, vs: this.filters.vs }
        : null;
    if (view && !sameView(view, this.filters)) this.apply(view, false);
  }

  /**
   * The view as the file holds it, or null when there is none. The file is only parsed, not checked,
   * so each part that has the wrong type becomes its default (the owner "", an empty custom period).
   */
  private normalised(v: unknown): View | null {
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    const c = o.custom && typeof o.custom === "object" ? (o.custom as Record<string, unknown>) : {};
    const str = (x: unknown) => (typeof x === "string" ? x : "");
    return {
      owner: str(o.owner),
      preset: str(o.preset),
      custom: { from: str(c.from), to: str(c.to) },
      vs: str(o.vs),
    };
  }

  /** Another project opened: as projectChanged(true). */
  resetProject(): void {
    this.projectChanged(true);
  }

  subscribe(fn: () => void): void {
    this.listeners.push(fn);
  }

  set(patch: Partial<ReportFilters>): void {
    this.apply(patch, true);
  }

  /**
   * Takes the new filters, keeps them in this browser and tells the screens. `store`: a new member,
   * period or comparison is also written to the project, but does not mark it unsaved: the next save writes it.
   */
  private apply(patch: Partial<ReportFilters>, store: boolean): void {
    this.filters = { ...this.filters, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.filters));
    } catch {
      // per-viewer convenience only
    }
    const { owner, preset, custom, vs } = this.filters;
    const project = this.session.state?.project;
    const stored = this.normalised(project?.getSettings().reportView);
    if (store && project && !(stored && sameView(stored, this.filters))) {
      const before = this.session.state.revision;
      // looking at a report is no edit: the view goes into the data without asking for a save
      this.session.change((p) => p.setSettings({ reportView: { owner, preset, custom: { ...custom }, vs } }), false);
      // the rows did not change: the model built for them stays
      const now = this.session.state.revision;
      if (this.cache?.revision === before) this.cache.revision = now;
      if (this.decided?.revision === before) this.decided.revision = now;
      // the change to the project already redraws the screens
      if (now !== before) return;
    }
    for (const fn of this.listeners) fn();
  }

  /** The report model for the current project revision and owner, or null with no project. */
  model(): Model | null {
    const s = this.session.state;
    if (!s.project) return null;
    let owner = this.filters.owner;
    if (this.cache?.revision !== s.revision || this.cache.owner !== owner) {
      const ledger = s.project.getLedger();
      const owners = new Set(ledger.map((r) => r.owner));
      if (owner !== "" && !owners.has(owner)) owner = "";
      const targetRows = ledger.filter((r) => r.rowType === "Target").map((r) => ({ ...r, rowType: "Actual" as const }));
      this.cache = { revision: s.revision, owner, model: new Model(ledger, owner), targets: new Model(targetRows, owner) };
    }
    return this.cache.model;
  }

  /** The target rows seen as a model, so any measure can be read for the targets. */
  targetModel(): Model | null {
    return this.model() ? this.cache!.targets : null;
  }

  /** The member the reports show ("" = every member), after a member no longer in the data falls back to everyone. */
  shownOwner(): string {
    return this.model() ? this.cache!.owner : "";
  }

  /**
   * The rows behind a target in a period, for the member the reports show: the same rows its
   * Tunnusluvut card sums, so the card, its Tapahtumat link and the Tavoitteet count agree.
   */
  targetRows(name: string, p: Period): LedgerRow[] {
    const m = this.model();
    return m ? targetMatches(m, this.cache!.targets, p, name) : [];
  }

  /** Per rule id, the transactions the saved rules give to that rule (the last match wins). */
  private decided: { revision: number; byRule: Map<string, Set<string>> } | null = null;

  /**
   * The rows a saved rule decides in a period, for the member the reports show: the same rows the
   * rule's editor lists as "voimassa". By transaction, not by the ledger's ruleId (a fix puts its
   * own id there, and fix ids and rule ids can be the same number).
   */
  ruleRows(id: string, p: Period): LedgerRow[] {
    const s = this.session.state;
    const m = this.model();
    if (!s.project || !m) return [];
    if (this.decided?.revision !== s.revision) {
      let rules: ReturnType<typeof compileRules> = [];
      try {
        rules = compileRules(s.project.getRules());
      } catch {
        // a saved rule that does not compile decides nothing here; Asetukset shows the error
      }
      const byRule = decidedTransactions(rules, s.project.getSourceRows());
      this.decided = { revision: s.revision, byRule };
    }
    const tx = this.decided.byRule.get(id);
    return tx ? m.rowsIn(p).filter((r) => tx.has(r.txId)) : [];
  }

  period(): Period | null {
    const m = this.model();
    if (!m || !m.lastMonth) return null;
    // presets count back from the last complete month; "all" and a custom period reach every row
    const p = this.filters.preset;
    const last = p === "all" || p === "custom" ? m.lastMonth : latestMonth(m.firstMonth, m.lastMonth);
    return resolvePeriod(p, m.firstMonth, last, this.filters.custom);
  }

  /** Opens Tapahtumat with the rows behind a number. */
  openRows(drill: Drill): void {
    this.drill = drill;
    if (location.hash === "#/rows") for (const fn of this.listeners) fn();
    else location.hash = "#/rows";
  }
}
