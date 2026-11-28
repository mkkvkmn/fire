// Tab strip scrolling: the selected tab ends up inside the strip, centred when there is room.
import { describe, expect, it } from "vitest";
import { nextTabIndex, scrollLeftFor, tabButton } from "./tabs";

const strip = { width: 343, scrollWidth: 825, scrollLeft: 0 };

describe("scrollLeftFor", () => {
  it("centres a tab that is off screen", () => {
    // tab at 400 to 500: its middle (450) goes to the strip's middle (171.5)
    expect(scrollLeftFor(strip, { left: 400, width: 100 })).toBe(279);
  });

  it("does not scroll past the end of the strip", () => {
    expect(scrollLeftFor(strip, { left: 746, width: 112 })).toBe(825 - 343);
  });

  it("stays at 0 for a tab at the start", () => {
    expect(scrollLeftFor(strip, { left: 0, width: 90 })).toBe(0);
  });

  it("counts the scroll position the strip already has", () => {
    expect(scrollLeftFor({ ...strip, scrollLeft: 200 }, { left: 100, width: 100 })).toBe(179);
  });
});

describe("nextTabIndex", () => {
  it("moves right and left with wrapping, and to the ends with Home and End", () => {
    expect(nextTabIndex(0, 3, "ArrowRight")).toBe(1);
    expect(nextTabIndex(2, 3, "ArrowRight")).toBe(0);
    expect(nextTabIndex(0, 3, "ArrowLeft")).toBe(2);
    expect(nextTabIndex(1, 3, "Home")).toBe(0);
    expect(nextTabIndex(1, 3, "End")).toBe(2);
    expect(nextTabIndex(1, 3, "Enter")).toBeNull();
  });
});

describe("tabButton", () => {
  it("marks only the selected tab as selected and in the Tab order", () => {
    const on = tabButton({ data: "main", id: "flows", selected: true, label: "Flows" });
    const off = tabButton({ data: "main", id: "fire", selected: false, label: "FiRe" });
    expect(on).toContain('role="tab"');
    expect(on).toContain('aria-selected="true"');
    expect(on).toContain('tabindex="0"');
    expect(on).toContain('data-main="flows"');
    expect(off).toContain('aria-selected="false"');
    expect(off).toContain('tabindex="-1"');
  });
});
