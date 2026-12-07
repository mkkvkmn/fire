// Pins the one money, percentage and number format in both languages: the minus glyph, the place of
// the euro sign, decimals and thousands.
import { afterAll, describe, expect, it } from "vitest";
import { formatInput, formatMoney, formatPercent } from "./format";
import { parseNumber } from "./numberField";
import { setLang } from "./texts";

// Intl puts a no-break space (U+00A0) between groups and before € and % in Finnish
const nb = (s: string) => s.replace(/ /g, " ");

afterAll(() => setLang("en"));

describe("formatMoney in English", () => {
  it("puts the euro sign first and writes the minus as U+2212", () => {
    setLang("en");
    expect(formatMoney(1234.5)).toBe("€1,234.50");
    expect(formatMoney(-8117.26)).toBe("−€8,117.26");
    expect(formatMoney(0)).toBe("€0.00");
    expect(formatMoney(NaN, { digits: 0 })).toBe("€0"); // a failed sum shows as zero, not "€NaN"
    expect(formatMoney(1234567, { digits: 0 })).toBe("€1,234,567");
  });

  it("signs a change and leaves a zero change unsigned", () => {
    setLang("en");
    expect(formatMoney(9680, { digits: 0, change: true })).toBe("+€9,680");
    expect(formatMoney(-9680, { digits: 0, change: true })).toBe("−€9,680");
    expect(formatMoney(0, { digits: 0, change: true })).toBe("€0");
  });

  it("shows no minus on a value that rounds to zero", () => {
    setLang("en");
    expect(formatMoney(-0.4, { digits: 0 })).toBe("€0");
    expect(formatMoney(-0.004)).toBe("€0.00");
  });

  it("rounds whole euros half up, as the reports always did", () => {
    setLang("en");
    expect(formatMoney(-2.5, { digits: 0 })).toBe("−€2");
    expect(formatMoney(2.5, { digits: 0 })).toBe("€3");
  });
});

describe("formatMoney in Finnish", () => {
  it("puts the euro sign last after a no-break space", () => {
    setLang("fi");
    expect(formatMoney(1234.5)).toBe(nb("1 234,50 €"));
    expect(formatMoney(-8117.26)).toBe(nb("−8 117,26 €"));
    expect(formatMoney(0)).toBe(nb("0,00 €"));
    expect(formatMoney(1234567, { digits: 0 })).toBe(nb("1 234 567 €"));
    expect(formatMoney(-9680, { digits: 0, change: true })).toBe(nb("−9 680 €"));
  });
});

describe("formatPercent and formatInput", () => {
  it("write a percentage the way each language does", () => {
    setLang("en");
    expect(formatPercent(0.5)).toBe("50%");
    expect(formatPercent(-0.048, { digits: 1, change: true })).toBe("−4.8%");
    expect(formatPercent(0.333, { digits: 1, trim: true })).toBe("33.3%");
    setLang("fi");
    expect(formatPercent(0.5)).toBe(nb("50 %"));
    expect(formatPercent(0.1, { digits: 1, change: true })).toBe(nb("+10,0 %"));
  });

  it("give an input value without thousands, so it reads back", () => {
    setLang("en");
    expect(formatInput(1234.5, 2)).toBe("1234.5");
    expect(formatInput(7, 1)).toBe("7");
    setLang("fi");
    expect(formatInput(-1500, 0)).toBe("−1500");
  });

  it.each(["en", "fi"] as const)("formatInput then parseNumber gives the same value back in %s", (lang) => {
    setLang(lang);
    // a split share of 1/3 as the Accounts editor prints it (percent, one decimal), FiRe and amount inputs
    expect(parseNumber(formatInput((1 / 3) * 100, 1))).toBe(33.3);
    expect(parseNumber(formatInput(50, 1))).toBe(50);
    expect(parseNumber(formatInput(12_345.67, 2))).toBe(12_345.67);
    expect(parseNumber(formatInput(-8_117.26, 2))).toBe(-8_117.26);
    expect(parseNumber(formatInput(1500, 0))).toBe(1500);
  });
});
