// Tests the change badge of the Dashboard: the debt change reads in the direction a reader expects.
import { afterEach, describe, expect, it, vi } from "vitest";
import { flowTree, FLOWS } from "../../analytics/flows";
import { avg12, Model } from "../../analytics/measures";
import { monthsBetween, type Period } from "../../analytics/period";
import type { ReportState } from "../../app/reportState";
import type { LedgerRow } from "../../engine/types";
import { runSample } from "../../engine/testing/sampleData";
import type { FireSettings } from "../../storage/project";
import {
  debtChange,
  debtDelta,
  deltaHtml,
  fireWithDefaults,
  flowValues,
  OverviewScreen,
  pctChange,
  SMALL_BASE,
  uncategorisedNote,
} from "./overview";
import { setLang } from "../../ui/texts";

setLang("en");
afterEach(() => vi.unstubAllGlobals());

describe("debt change", () => {
  it("shows a minus sign and the good (up) style when the debt fell", () => {
    // debts are stored negative: -202 000 became -192 320
    const badge = debtDelta(-192_320, -202_000);
    expect(badge).toContain("−4.8");
    expect(badge).not.toContain("+");
    expect(badge).toContain("delta up");
  });

  it("shows a plus sign and the bad (down) style when the debt grew", () => {
    const badge = debtDelta(-210_000, -200_000);
    expect(badge).toContain("+5.0");
    expect(badge).toContain("delta down");
  });

  it("shows nothing without a comparison value", () => {
    expect(debtDelta(-100, null)).toBe("");
  });

  it("keeps a plain rise as good for assets", () => {
    expect(deltaHtml(110, 100, true)).toContain("delta up");
  });
});

describe("debt change in the Wealth table", () => {
  it("reads a falling debt the same way as the Dashboard card", () => {
    const c = debtChange(-192_320, -202_000);
    expect(c.change).toBe(-9_680);
    expect(c.good).toBe(true);
    expect(debtDelta(-192_320, -202_000)).toContain(`${c.pct}</span>`);
    expect(debtDelta(-192_320, -202_000)).toContain("delta up");
  });

  it("reads a growing debt as bad, with a plus sign", () => {
    const c = debtChange(-210_000, -200_000);
    expect(c.change).toBe(10_000);
    expect(c.good).toBe(false);
    expect(c.pct).toBe("+5.0%");
    expect(debtDelta(-210_000, -200_000)).toContain("delta down");
  });

  it("adds up: mixed-sign debt rows sum to the change of the debt total", () => {
    const rows: [number, number][] = [
      [-800, -1000],
      [300, 100],
    ];
    const total = debtChange(-500, -900);
    const sum = rows.reduce((a, [now, before]) => a + debtChange(now, before).change, 0);
    expect(sum).toBe(total.change);
    expect(total.change).toBe(-400);
  });

  it("reads a balance that crosses zero by how far it moved", () => {
    const c = debtChange(50, -100);
    expect(c.change).toBe(-150);
    expect(c.good).toBe(true);
  });

  it("reads a growing credit balance as good, not as a debt that grew", () => {
    const c = debtChange(300, 100);
    expect(c.change).toBe(-200);
    expect(c.good).toBe(true);
    expect(debtDelta(300, 100)).toContain("delta up");
  });

  it("gives an unchanged debt the same colour on the card and in the table", () => {
    expect(debtChange(-100, -100).good).toBe(true);
    expect(debtDelta(-100, -100)).toContain("0.0%");
    expect(debtDelta(-100, -100)).toContain("delta up");
  });
});

describe("percentage of a change", () => {
  it("shows no percentage when the earlier value is under SMALL_BASE (1 €)", () => {
    expect(SMALL_BASE).toBe(1);
    // a debt of 0.10 € that became 12 500 € would read +12 499 900.0%
    expect(debtChange(-12_500, -0.1).pct).toBe("");
    expect(debtDelta(-12_500, -0.1)).toBe("");
    expect(pctChange(500, 0.99)).toBe("");
    expect(pctChange(500, 0)).toBe("");
  });

  it("shows the percentage from an earlier value of 1 € up", () => {
    expect(pctChange(2, 1)).toBe("+100.0%");
    expect(pctChange(-90, -100)).toBe("+10.0%");
  });

  it("keeps one decimal up to 999.0 % and caps above it", () => {
    expect(pctChange(1099, 100)).toBe("+999.0%"); // exactly 999.0 %: at the cap, unchanged
    expect(pctChange(1099.04, 100)).toBe("+999.0%"); // 999.04 % still rounds to 999.0
    expect(pctChange(1000, 100)).toBe("+900.0%");
  });

  it("caps a change over +999 % with no decimal and no extra mark", () => {
    expect(pctChange(1099.06, 100)).toBe("+999%"); // 999.06 % would round to 999.1
    expect(pctChange(1099.5, 100)).toBe("+999%"); // would round to 999.5
    expect(pctChange(12_500, 5)).toBe("+999%");
  });

  it("caps a change under -999 % with the minus sign", () => {
    // a balance of 100 that fell to -1 000 is -1 100 %
    expect(pctChange(-1000, 100)).toBe("−999%");
    expect(pctChange(-899, 100)).toBe("−999.0%");
  });

  it("caps in Finnish too", () => {
    setLang("fi");
    try {
      expect(pctChange(12_500, 5)).toBe("+999 %");
      expect(pctChange(-1000, 100)).toBe("−999 %");
      expect(pctChange(1099, 100)).toBe("+999,0 %");
    } finally {
      setLang("en");
    }
  });
});

describe("the flow chart narrowed to one line of the table", () => {
  const m = new Model(runSample().ledger, "mkk");
  const year = { from: "2024-01", to: "2024-12" };
  const months = monthsBetween(year.from, year.to).map((x) => ({ from: x, to: x }));
  const spec = FLOWS.menot;
  /** A line's own filter, as the table gives it to the chart: without the flow's base. */
  const own = (f: object) => Object.fromEntries(Object.entries(f).filter(([k]) => !(k in spec.base)));

  it("draws the months of that line: they add up to the line's amount in the table", () => {
    // the lines and the lines under them
    const top = flowTree(m, "menot", year).filter((n) => !n.inactive);
    const lines = [...top, ...top.flatMap((n) => n.children.filter((c) => !c.inactive))];
    expect(lines.length).toBeGreaterThan(1);
    for (const n of lines) {
      const v = flowValues(m, months, spec.measure, own(n.filter));
      expect(v.now.reduce((a, b) => a + b, 0)).toBeCloseTo(n.amount, 6);
      expect(v.avg.at(-1)).toBeCloseTo(avg12(m, "2024-12", spec.measure, own(n.filter))!, 6);
    }
  });

  it("is a part of the whole: every month's lines add up to the month's total", () => {
    const lines = flowTree(m, "menot", year);
    const all = flowValues(m, months, spec.measure).now;
    const parts = lines.map((n) => flowValues(m, months, spec.measure, own(n.filter)).now);
    months.forEach((_, i) => expect(parts.reduce((a, p) => a + p[i]!, 0)).toBeCloseTo(all[i]!, 6));
  });
});

describe("the Spending table with a category open", () => {
  it("reads each row a few times, however many payees the category has", () => {
    let reads = 0;
    const base = runSample().ledger.find((r) => r.rowType === "Actual")!;
    const row = (i: number): LedgerRow => ({
      ...base,
      month: `2024-${String((i % 12) + 1).padStart(2, "0")}`,
      category: "ruoka",
      subCategory: "",
      description: `Kauppa ${i}`,
      get class() {
        reads++;
        return "menot";
      },
    });
    const model = new Model(Array.from({ length: 1000 }, (_, i) => row(i)));
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ main: "flows", flowTab: "menot" }), setItem: () => undefined });
    vi.stubGlobal("document", { addEventListener: () => undefined });
    const root = { innerHTML: "", addEventListener: () => undefined, querySelector: () => null, querySelectorAll: () => [] };
    const year = { from: "2024-01", to: "2024-12" };
    const state = {
      filters: { owner: "", preset: "custom", custom: year, vs: "prevYear" },
      model: () => model,
      period: () => year,
      targetModel: () => null,
      owners: () => [],
      session: { state: { project: null } },
    };
    const screen = new OverviewScreen(root as unknown as HTMLElement, state as unknown as ReportState);
    (screen as unknown as { open: Set<string> }).open.add("menot/ruoka");
    screen.render();
    expect(root.innerHTML.match(/<tr class="sub/g)).toHaveLength(1000);
    expect(reads).toBeLessThan(200 * 1000);
  });
});

describe("the picked targets", () => {
  it("leave the browser when the project closes or another opens; the rest of the view stays", () => {
    const store = new Map([["fire.overviewView", JSON.stringify({ main: "wealth", goals: ["Talo"] })]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    vi.stubGlobal("document", { addEventListener: () => undefined });
    const root = { innerHTML: "", addEventListener: () => undefined, querySelector: () => null, querySelectorAll: () => [] };
    const screen = new OverviewScreen(root as unknown as HTMLElement, {} as unknown as ReportState);
    screen.projectChanged();
    expect(store.get("fire.overviewView")).not.toContain("Talo");
    expect(JSON.parse(store.get("fire.overviewView")!)).toMatchObject({ main: "wealth", goals: [] });
  });
});

describe("fireWithDefaults", () => {
  it("reads a good settings object as it is", () => {
    expect(fireWithDefaults({ spend: 3000, invest: 800, ret: 6, tax: 20, rate: 3.5 })).toEqual({
      spend: 3000,
      invest: 800,
      ret: 6,
      tax: 20,
      rate: 3.5,
    });
  });

  it("gives the default rate for null, text, 0 and out-of-range rates", () => {
    for (const rate of [null, "4", 0, -2, 101, NaN]) {
      expect(fireWithDefaults({ rate } as unknown as Partial<FireSettings>).rate).toBe(4);
    }
  });

  it("gives the default tax for values the tax field would refuse", () => {
    expect(fireWithDefaults({ tax: null } as unknown as Partial<FireSettings>).tax).toBe(25);
    expect(fireWithDefaults({ tax: 96 }).tax).toBe(25);
  });

  it("keeps a negative investing value and gives the default return for a value that is not a number", () => {
    expect(fireWithDefaults({ invest: -300 }).invest).toBe(-300);
    expect(fireWithDefaults({ invest: null } as unknown as Partial<FireSettings>).invest).toBe(500);
    expect(fireWithDefaults({ ret: null } as unknown as Partial<FireSettings>).ret).toBe(5);
    expect(fireWithDefaults({ ret: "x" } as unknown as Partial<FireSettings>).ret).toBe(5);
    expect(fireWithDefaults({ ret: 6 }).ret).toBe(6);
  });

  it("rounds spending to whole euros, as the field shows it, and keeps no spending as null", () => {
    expect(fireWithDefaults({ spend: 4000.5 }).spend).toBe(4001);
    expect(fireWithDefaults({ spend: null }).spend).toBeNull();
    expect(fireWithDefaults({ spend: "x" } as unknown as Partial<FireSettings>).spend).toBeNull();
  });
});

describe("the earlier series in the Varallisuus chart", () => {
  /** The rendered page: Varallisuus, with the period and the tab given. */
  function page(custom: Period, wealthTab: string): string {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ main: "wealth", wealthTab }), setItem: () => undefined });
    vi.stubGlobal("document", { addEventListener: () => undefined });
    const root = { innerHTML: "", addEventListener: () => undefined, querySelector: () => null, querySelectorAll: () => [] };
    const month = (m: string): LedgerRow => ({ ...BALANCE, rowId: m, txId: m, date: `${m}-28`, month: m });
    const model = new Model(monthsBetween("2020-01", "2023-12").map(month));
    const state = {
      filters: { owner: "", preset: "custom", custom, vs: "prevYear" },
      model: () => model,
      period: () => custom,
      targetModel: () => null,
      owners: () => [],
      session: { state: { project: null } },
    };
    new OverviewScreen(root as unknown as HTMLElement, state as unknown as ReportState).render();
    return root.innerHTML;
  }
  const BALANCE: LedgerRow = {
    rowId: "",
    txId: "",
    date: "",
    month: "",
    account: "tili",
    description: "Saldo",
    info: "",
    amountOriginal: 100,
    class: "varat",
    category: "käteinen",
    subCategory: "",
    ruleId: "1",
    sourceFile: "f.csv",
    rowType: "Actual",
    share: 1,
    amount: 100,
    owner: "a",
    split: false,
  };

  it.each(["all", "varat"])("says how many years earlier it is from (tab %s)", (tab) => {
    const two = page({ from: "2022-01", to: "2023-12" }, tab);
    expect(two).toContain(", 2 years earlier");
    expect(two).not.toContain("a year earlier");
    expect(page({ from: "2023-01", to: "2023-12" }, tab)).toContain("a year earlier");
  });
});

describe("rows with no category on the Dashboard", () => {
  const row = (txId: string, month: string, cls: string, amount: number, owner = "a") =>
    ({ rowId: `${txId}-${owner}`, txId, month, class: cls, amount, owner, rowType: "Actual" }) as LedgerRow;
  const year = { from: "2024-01", to: "2024-12" };

  it("are counted as transactions with their sum, with a link to where they get a category", () => {
    // t1 is shared by two members: one transaction
    const m = new Model([
      row("t1", "2024-03", "", -10),
      row("t1", "2024-03", "", -10, "b"),
      row("t2", "2024-04", "", -5),
      row("t3", "2024-04", "menot", -7),
    ]);
    const note = uncategorisedNote(m, year, "");
    expect(note).toContain("2 rows");
    expect(note).toContain("25");
    expect(note).toContain('href="#/import/classify"');
  });

  it("keep the link while one of them is in an open month", () => {
    const m = new Model([row("t1", "2024-03", "", -10), row("t2", "2024-04", "", -5)]);
    expect(uncategorisedNote(m, year, "2024-03")).toContain('href="#/import/classify"');
    expect(uncategorisedNote(m, year, "2024-03")).not.toContain("locked");
  });

  it("are a line with the reason and no link when all are in locked months", () => {
    const note = uncategorisedNote(new Model([row("t1", "2024-03", "", -10)]), year, "2024-03");
    expect(note).toContain("1 row");
    expect(note).toContain("Its month is locked.");
    expect(note).not.toContain("<a ");
    const two = new Model([row("t1", "2024-02", "", -10), row("t2", "2024-03", "", -5)]);
    expect(uncategorisedNote(two, year, "2024-03")).toContain("Their months are locked.");
  });

  it("give no line when the period has none", () => {
    const m = new Model([row("t1", "2023-03", "", -10), row("t3", "2024-04", "menot", -7)]);
    expect(uncategorisedNote(m, year, "")).toBe("");
  });
});
