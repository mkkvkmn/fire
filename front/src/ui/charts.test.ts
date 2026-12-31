// Chart layout: stacked bars share a slot and scale by their total; value labels show only when
// every label fits.
import { describe, expect, it } from "vitest";
import { chartWidth, drawsCharts, redrawOnResize, renderChart, toggleSeries } from "./charts";

const labels = (svg: string) => [...svg.matchAll(/<text class="lbl"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);

describe("charts", () => {
  it("stacks bars with the same key and labels the stack total", () => {
    const svg = renderChart({
      title: "t",
      categories: ["a", "b"],
      format: String,
      series: [
        { name: "x", role: "sij", kind: "bar", stack: "s", values: [5, 1] },
        { name: "y", role: "inv", kind: "bar", stack: "s", values: [7, 2] },
      ],
    });
    expect(labels(svg)).toEqual(["12", "3"]);
    // the scale reaches the stack total, not the largest single bar
    expect(svg).toContain(">12<");
  });

  it("leaves labels out when they do not fit", () => {
    const many = Array.from({ length: 40 }, (_, i) => String(i));
    const svg = renderChart({
      title: "t",
      categories: many,
      format: String,
      series: [{ name: "x", role: "menot", kind: "bar", values: many.map(() => 123456) }],
    });
    expect(labels(svg)).toEqual([]);
  });

  it("draws narrow at phone width so the text renders at its own size", () => {
    expect(chartWidth(1000, 375)).toBe(293);
    expect(chartWidth(1000, 1440)).toBe(1000);
    expect(chartWidth(720, undefined)).toBe(720);
  });

  it("draws at the width of the card on a page between a phone and a wide window", () => {
    expect(chartWidth(1000, 820)).toBe(738);
    expect(chartWidth(1000, 1024)).toBe(646);
    expect(chartWidth(1000, 1280)).toBe(902);
    expect(chartWidth(720, 1280)).toBe(720);
  });

  it("redraws only the Dashboard when the page width changes", () => {
    expect(drawsCharts("overview")).toBe(true);
    for (const route of ["rows", "import", "settings", "project", "welcome"]) expect(drawsCharts(route)).toBe(false);
  });

  it("does not redraw the Dashboard while a FiRe input is typed in, so the typed value stays", () => {
    const fireInput = { matches: (sel: string): boolean => sel === "[data-fire]" };
    const otherField = { matches: () => false };
    expect(redrawOnResize("overview", fireInput)).toBe(false);
    expect(redrawOnResize("overview", otherField)).toBe(true);
    expect(redrawOnResize("overview", null)).toBe(true);
    expect(redrawOnResize("settings", null)).toBe(false);
  });
});

describe("a series switched off in the legend", () => {
  // a chart is told from another by its title: each test takes its own
  const chart = (title: string) =>
    renderChart({
      title,
      categories: ["a", "b"],
      format: String,
      series: [
        { name: "big", role: "tulot", kind: "bar", values: [900, 800] },
        { name: "small", role: "menot", kind: "bar", values: [5, 7] },
      ],
    });
  const pressed = (svg: string, name: string) => new RegExp(`data-legend="${name}"[^>]*aria-pressed="(\\w+)"`).exec(svg)?.[1];
  const drawing = (svg: string) => svg.slice(svg.indexOf("<svg"), svg.indexOf("</svg>"));

  it("is not drawn, and the scale follows the series that are on", () => {
    expect(labels(chart("scale"))).toEqual(["900", "800", "5", "7"]);
    toggleSeries("scale", "big");
    const svg = chart("scale");
    expect(labels(svg)).toEqual(["5", "7"]);
    expect(drawing(svg)).not.toContain("s-tulot");
    expect(drawing(svg)).not.toContain(">900<");
  });

  it("stays in the legend and in the table, marked as off, and a second click puts it back", () => {
    toggleSeries("legend", "big");
    const svg = chart("legend");
    expect([pressed(svg, "big"), pressed(svg, "small")]).toEqual(["false", "true"]);
    expect(svg).toContain('<th class="num">big</th>');
    toggleSeries("legend", "big");
    expect(pressed(chart("legend"), "big")).toBe("true");
    expect(labels(chart("legend"))).toEqual(["900", "800", "5", "7"]);
  });

  it("is off in its own chart only", () => {
    toggleSeries("another chart", "big");
    expect(pressed(chart("own"), "big")).toBe("true");
  });
});
