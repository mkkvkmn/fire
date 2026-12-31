// Import rows and Save profile can block the page for seconds: the pressed button shows that it works.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImportFlow } from "../../app/importFlow";
import type { Session } from "../../app/session";
import { ImportScreen } from "./importScreen";

afterEach(() => vi.unstubAllGlobals());

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The screen on a fake page, with a session that notes how the pressed button looked when the work started. */
function setup(act: string) {
  const page = { addEventListener: () => undefined, querySelector: () => null };
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", page);
  vi.stubGlobal("location", { hash: "" });
  const attributes = new Map<string, string>();
  const spinner = { remove: vi.fn() };
  const button = {
    dataset: { imp: act },
    disabled: false,
    setAttribute: (k: string, v: string) => attributes.set(k, v),
    removeAttribute: (k: string) => attributes.delete(k),
    insertAdjacentHTML: vi.fn(),
    querySelector: () => spinner,
    closest: (selector: string) => (selector === "button[data-imp]" ? button : null),
  };
  const atWork: unknown[] = [];
  const session = {
    state: { project: {} },
    change: () => void atWork.push([attributes.get("aria-busy"), button.disabled, button.insertAdjacentHTML.mock.calls.length]),
  };
  const row = { txId: "a-1" };
  const flow = {
    staging: { keepDuplicates: new Set() },
    data: () => ({ preview: { rows: [row], duplicates: [] } }),
    touch: () => undefined,
  };
  const root = { addEventListener: () => undefined, querySelector: () => null };
  const screen = new ImportScreen(
    root as unknown as HTMLElement,
    session as unknown as Session,
    flow as unknown as ImportFlow,
    {} as ConstructorParameters<typeof ImportScreen>[3],
  );
  const inside = screen as unknown as { onClick(e: unknown): Promise<void>; editor: unknown };
  return { button, atWork, attributes, inside, press: () => inside.onClick({ target: button }) };
}

describe("a slow action on the Import page", () => {
  it.each(["commit", "saveProfile"])("shows the spinner before it starts, and takes no second press: %s", async (act) => {
    const s = setup(act);
    s.inside.editor = { key: 1, ed: { problem: () => "", fieldProblem: () => null } };
    await s.press();
    await s.press();
    expect(s.atWork).toEqual([]);
    expect(s.attributes.get("aria-busy")).toBe("true");
    await tick(60);
    expect(s.atWork).toEqual([["true", true, 1]]);
    // done: the button can be pressed again, also when the work failed
    expect(s.button.disabled).toBe(false);
    expect(s.attributes.has("aria-busy")).toBe(false);
  });
});
