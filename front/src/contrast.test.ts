// Computes the contrast of the adjusted colour tokens straight from style.css (WCAG 2 formula), so a
// later colour change cannot drop text below 4.5:1 or a field edge and chart mark below 3:1.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "style.css"), "utf8");

/** The hex tokens of the first block that starts with `start` (the dark :root, or the print :root). */
function tokens(start: string): Record<string, string> {
  const at = css.indexOf(start);
  const block = css.slice(at, css.indexOf("}", at));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const dark = tokens(":root {");
const print = tokens("@media print {\n  :root {");

describe("dark theme contrast", () => {
  it.each(["--fg", "--muted", "--faint"])("%s text is at least 4.5:1 on every surface", (fg) => {
    for (const bg of ["--bg", "--surface", "--surface-2", "--raised"]) expect(ratio(dark[fg]!, dark[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("the debt tag's text is at least 4.5:1 on every surface", () => {
    for (const bg of ["--bg", "--surface", "--surface-2", "--raised"])
      expect(ratio(dark["--velat"]!, dark[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("form field edges are at least 3:1 on the field fill and the surfaces", () => {
    for (const bg of ["--surface", "--surface-2", "--raised"]) expect(ratio(dark["--border-input"]!, dark[bg]!)).toBeGreaterThanOrEqual(3);
  });

  it.each(["--c-vrt", "--c-sij", "--c-tulot", "--c-menot", "--c-velat"])("chart mark %s is at least 3:1 on the card surface", (mark) => {
    expect(ratio(dark[mark]!, dark["--surface"]!)).toBeGreaterThanOrEqual(3);
  });
});

describe("print contrast", () => {
  it.each(["--fg", "--muted", "--faint"])("%s text is at least 4.5:1 on the print surfaces", (fg) => {
    for (const bg of ["--surface", "--surface-2", "--raised"]) expect(ratio(print[fg]!, print[bg]!)).toBeGreaterThanOrEqual(4.5);
  });
});
