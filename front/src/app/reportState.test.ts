// Tests that the report filters that belong to a project reset when another project opens.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "./session";
import { ReportState } from "./reportState";

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
});

const newState = () => new ReportState({} as Session);

/** A session with one open project that keeps only its settings, and counts its changes. */
function fakeSession(reportView: unknown = null) {
  const settings: Record<string, unknown> = { reportView };
  const project = { getSettings: () => settings, setSettings: (patch: Record<string, unknown>) => void Object.assign(settings, patch) };
  const session = {
    state: { project, revision: 1, dirty: false },
    changes: 0,
    change(fn: (p: typeof project) => void, markDirty = true) {
      fn(project);
      if (markDirty) session.state.dirty = true;
      session.state.revision++;
      session.changes++;
    },
  };
  return { session, settings };
}

describe("report state across projects", () => {
  it("resets the owner filter and the click-through on a project change", () => {
    const state = newState();
    state.set({ owner: "Ada" });
    state.drill = { filter: {} };
    state.projectChanged(true);
    expect(state.filters.owner).toBe("");
    expect(state.drill).toBeNull();
    expect(JSON.parse(store.get("fire.reportFilters")!).owner).toBe("");
  });

  it("resets the custom period on a project change, and keeps the preset", () => {
    const state = newState();
    state.set({ preset: "custom", custom: { from: "2024-01", to: "2024-06" } });
    state.projectChanged(true);
    expect(state.filters.custom).toEqual({ from: "", to: "" });
    expect(state.filters.preset).toBe("custom");
    expect(JSON.parse(store.get("fire.reportFilters")!).custom).toEqual({ from: "", to: "" });
  });

  it("keeps the other filters on a project change", () => {
    const state = newState();
    state.set({ vs: "none" });
    state.projectChanged(true);
    expect(state.filters.vs).toBe("none");
  });

  it("a new ReportState reads the stored owner, and a fresh project clears it", () => {
    newState().set({ owner: "Ada" });
    const reloaded = newState();
    expect(reloaded.filters.owner).toBe("Ada");
    reloaded.projectChanged(true);
    expect(reloaded.filters.owner).toBe("");
  });

  it("writes the member and the period to the project, and nothing else", () => {
    const { session, settings } = fakeSession();
    const state = new ReportState(session as unknown as Session);
    state.set({ owner: "Ada" });
    state.set({ preset: "custom", custom: { from: "2024-01", to: "2024-06" } });
    expect(settings.reportView).toEqual({ owner: "Ada", preset: "custom", custom: { from: "2024-01", to: "2024-06" }, vs: "prevYear" });
    expect(session.changes).toBe(2);
    state.set({ vs: "target" });
    expect((settings.reportView as { vs: string }).vs).toBe("target");
    expect(session.changes).toBe(3);
    // a choice that is already stored does not touch the project
    state.set({ owner: "Ada" });
    state.set({ vs: "target" });
    expect(session.changes).toBe(3);
  });

  it("takes the member and the period from the project that opens, without writing them back", () => {
    newState().set({ owner: "Ada", preset: "lastYear" });
    const { session } = fakeSession({ owner: "Bea", preset: "last12", custom: { from: "", to: "" }, vs: "none" });
    const state = new ReportState(session as unknown as Session);
    let told = 0;
    state.subscribe(() => told++);
    state.projectChanged(true);
    expect(state.filters.owner).toBe("Bea");
    expect(state.filters.preset).toBe("last12");
    expect(state.filters.vs).toBe("none");
    expect(session.changes).toBe(0);
    expect(told).toBe(1);
  });

  it("a project with nothing stored: a fresh one clears the member, a restored one keeps this browser's", () => {
    newState().set({ owner: "Ada" });
    const fresh = new ReportState(fakeSession().session as unknown as Session);
    fresh.projectChanged(true);
    expect(fresh.filters.owner).toBe("");
    newState().set({ owner: "Ada" });
    const restored = new ReportState(fakeSession().session as unknown as Session);
    restored.projectChanged(false);
    expect(restored.filters.owner).toBe("Ada");
  });

  it("keeps the preset and the comparison it has when the project names none, or one this version does not know", () => {
    const { session } = fakeSession({ owner: "", preset: "decade", custom: { from: "", to: "" } });
    const state = new ReportState(session as unknown as Session);
    state.projectChanged(true);
    expect(state.filters.preset).toBe("thisYear");
    expect(state.filters.vs).toBe("prevYear");
  });

  it("writes the view into the project without marking it unsaved", () => {
    const { session, settings } = fakeSession();
    const state = new ReportState(session as unknown as Session);
    state.set({ owner: "Ada", preset: "all" });
    expect(session.state.dirty).toBe(false);
    expect(settings.reportView).toMatchObject({ owner: "Ada", preset: "all" });
  });

  it("uses the defaults for a stored view of the wrong shape, and does not throw", () => {
    for (const broken of [{ owner: "Ada", preset: "all", vs: "none" }, 5, "text", { owner: 3, preset: "all", custom: 7 }]) {
      const { session } = fakeSession(broken);
      const state = new ReportState(session as unknown as Session);
      expect(() => state.projectChanged(true)).not.toThrow();
      expect(() => state.set({ vs: "target" })).not.toThrow();
      expect(state.filters.custom).toEqual({ from: "", to: "" });
    }
  });
});
