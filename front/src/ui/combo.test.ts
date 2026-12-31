// The option the arrow keys are on is told to a screen reader.
import { describe, expect, it } from "vitest";
import { markActive } from "./combo";

/** The parts of an element that markActive uses. */
function fake() {
  const attributes = new Map<string, string>();
  const el = {
    id: "",
    active: false,
    attributes,
    classList: { toggle: (_: string, on: boolean) => void (el.active = on) },
    setAttribute: (k: string, v: string) => void attributes.set(k, v),
    removeAttribute: (k: string) => (k === "id" ? void (el.id = "") : void attributes.delete(k)),
  };
  return el;
}

describe("combo", () => {
  it("names the option the arrow keys are on, and none once the list closes", () => {
    const input = fake();
    const options = [fake(), fake()];
    const mark = (at: number) => markActive(input as unknown as HTMLElement, options as unknown as HTMLElement[], at);
    const named = () => options.map((o) => o.id !== "" && o.id === input.attributes.get("aria-activedescendant"));
    mark(0);
    expect(named()).toEqual([true, false]);
    mark(1);
    expect(named()).toEqual([false, true]);
    expect(options.map((o) => o.active)).toEqual([false, true]);
    mark(-1);
    expect(named()).toEqual([false, false]);
    expect(input.attributes.has("aria-activedescendant")).toBe(false);
  });
});
