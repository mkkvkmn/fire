// Tab strip scrolling: the selected tab ends up inside the strip, centred when there is room.
import { describe, expect, it } from "vitest";
import { scrollLeftFor } from "./tabs";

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
