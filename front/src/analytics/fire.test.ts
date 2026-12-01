// Tests for the FiRe projection.
import { describe, expect, it } from "vitest";
import { fireTarget, projectFire } from "./fire";

describe("fire", () => {
  it("grosses the 25x target up for tax", () => {
    expect(fireTarget(1578, 0.25)).toBeCloseTo(631200, 0);
    expect(fireTarget(1000, 0)).toBe(300000);
  });

  it("takes the withdrawal rate: a lower rate needs more, and 4 % is the 25x of before", () => {
    expect(fireTarget(1000, 0, 0.04)).toBeCloseTo(300000, 6);
    expect(fireTarget(1000, 0, 0.03)).toBeCloseTo(400000, 6);
    expect(fireTarget(2500, 0.18, 0.0296)).toBeCloseTo(1235992, -1);
    // no rate, or one that is not a rate, cannot make the target endless
    expect(Number.isFinite(fireTarget(1000, 0, 0))).toBe(true);
    const base = { spendMonthly: 1578, investMonthly: 500, returnRate: 0.07, taxRate: 0.25, start: 64300, startMonth: "2024-12" };
    expect(projectFire({ ...base, withdrawRate: 0.03 }).months!).toBeGreaterThan(projectFire(base).months!);
    expect(projectFire({ ...base, withdrawRate: 0.04 }).month).toBe(projectFire(base).month);
  });

  it("finds the month the investments reach the target (mockup example: 11/2047)", () => {
    const r = projectFire({ spendMonthly: 1578, investMonthly: 500, returnRate: 0.07, taxRate: 0.25, start: 64300, startMonth: "2024-12" });
    expect(r.month).toBe("2047-11");
    expect(r.months).toBe(275);
    expect(r.years[0]).toEqual({ year: 2025, value: expect.closeTo(75000, -2) });
    // the forecast stops in the year the target is reached: the first year end at or over it
    expect(r.years.at(-1)?.year).toBe(2047);
    expect(r.years.at(-1)!.value).toBeGreaterThanOrEqual(r.target);
    expect(r.years.at(-2)!.value).toBeLessThan(r.target);
  });

  it("is reached at once when the investments already cover it, and never with nothing coming in", () => {
    expect(projectFire({ spendMonthly: 100, investMonthly: 0, returnRate: 0, taxRate: 0, start: 1e6, startMonth: "2024-01" }).months).toBe(
      0,
    );
    const never = projectFire({ spendMonthly: 1000, investMonthly: 0, returnRate: 0, taxRate: 0, start: 0, startMonth: "2024-01" });
    expect(never.month).toBeNull();
    expect(never.years.length).toBe(30);
  });
});
