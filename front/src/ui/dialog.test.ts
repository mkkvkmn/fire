// Tests which button a dialog focuses first: a destructive question starts on Cancel, so Enter
// cannot remove work by accident. The dialog needs a DOM; a small stand-in records the focus.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ask } from "./dialog";
import { setLang } from "./texts";

let focused = "";

function fakeElement(name: string) {
  return { addEventListener: () => undefined, focus: () => (focused = name) };
}

function fakeDialog() {
  const parts: Record<string, ReturnType<typeof fakeElement>> = {
    form: fakeElement("form"),
    '[data-d="cancel"]': fakeElement("cancel"),
    '[data-d="ok"]': fakeElement("ok"),
  };
  return {
    className: "",
    innerHTML: "",
    open: false,
    ...fakeElement("dialog"),
    querySelector: (sel: string) => parts[sel] ?? null,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    remove: () => undefined,
  };
}

beforeAll(() => {
  setLang("en");
  vi.stubGlobal("document", { createElement: fakeDialog, body: { append: () => undefined } });
});
afterAll(() => {
  vi.unstubAllGlobals();
  setLang("fi");
});

describe("dialog first focus", () => {
  it("focuses Cancel when the action is destructive", () => {
    void ask("Close the project?", { danger: true });
    expect(focused).toBe("cancel");
  });

  it("focuses the OK button when the action is not destructive", () => {
    void ask("Continue?");
    expect(focused).toBe("ok");
  });
});
