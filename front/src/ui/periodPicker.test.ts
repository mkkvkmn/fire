// The number of months on the period button.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeriodPicker } from "./periodPicker";
import { setLang } from "./texts";

afterEach(() => {
  vi.unstubAllGlobals();
  setLang("fi");
});

describe("period picker", () => {
  it("says one month and several months", () => {
    vi.stubGlobal("document", { addEventListener: () => undefined });
    setLang("en");
    const picker = new PeriodPicker({ first: () => "2024-01", last: () => "2024-06", onChange: () => undefined });
    const shown = (from: string, to: string) => {
      picker.set(from, to);
      const host = { classList: { add: () => undefined, toggle: () => undefined }, innerHTML: "" };
      picker.mount(host as unknown as HTMLElement);
      return host.innerHTML;
    };
    expect(shown("2024-02", "2024-02")).toContain("1 month");
    expect(shown("2024-02", "2024-02")).not.toContain("1 months");
    expect(shown("2024-01", "2024-03")).toContain("3 months");
  });
});
