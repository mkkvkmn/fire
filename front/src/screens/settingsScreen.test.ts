// Tests that the settings screen shows the open project's own settings, never another project's
// (the draft is kept per project, not only per revision).
import type { SqlJsStatic } from "sql.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ReportState } from "../app/reportState";
import type { Session, SessionState } from "../app/session";
import { defaultProfile } from "../engine/profiles";
import type { Fix, SourceRow } from "../engine/types";
import { importFile, rebuildLedger, setLock } from "../project/service";
import { Project } from "../storage/project";
import { loadSqlJs } from "../storage/sqljs";
import { ask, askText } from "../ui/dialog";
import { migrationList } from "../project/categories";
import { RESERVED_PATHS } from "../engine/reserved";
import { showToast } from "../ui/toast";
import { setLang } from "../ui/texts";
import { ProjectScreen } from "./projectScreen";
import type { Draft } from "./settings/model";
import { SettingsScreen } from "./settingsScreen";

// The prompt itself is the app's dialog; the tests answer it.
vi.mock("../ui/dialog", () => ({ ask: vi.fn(), askText: vi.fn() }));
// Luokat tells why it refused through a toast; the tests read what it said.
vi.mock("../ui/toast", () => ({ showToast: vi.fn() }));

let SQL: SqlJsStatic;
const savedDocument = (globalThis as { document?: unknown }).document;
const savedLocation = (globalThis as { location?: unknown }).location;
/** Tallenna shows its spinner first and saves a moment later: wait for the save. */
const afterSave = () => new Promise((r) => setTimeout(r, 60));

beforeAll(async () => {
  SQL = await loadSqlJs();
});
afterAll(() => {
  if (savedDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else (globalThis as { document?: unknown }).document = savedDocument;
  if (savedLocation === undefined) delete (globalThis as { location?: unknown }).location;
  else (globalThis as { location?: unknown }).location = savedLocation;
});

/** A project with one rule, one target and one account owner, all named after `tag`. */
function project(tag: string): Project {
  const p = Project.create(SQL);
  p.setRules([{ id: "1", account: tag, description: tag, info: "", amount: "any", class: "menot", category: tag, subCategory: "" }]);
  p.setTargets([
    { name: tag, start: "2024-01-01", end: "2024-12-31", owner: tag, monthlyAmount: 1, class: "menot", category: "", subCategory: "" },
  ]);
  p.setSettings({ defaultOwner: tag, accountOwners: { [tag]: tag } });
  return p;
}

/** The screen on a fake page: only what render() touches. */
function screenFor(state: { project: Project | null; revision: number }, onOverlayClose: () => void = () => {}) {
  const root = {
    innerHTML: "",
    hidden: false,
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
  (globalThis as { document?: unknown }).document = { addEventListener: () => {}, querySelector: () => null, activeElement: null };
  const session = { state: state as SessionState, change: vi.fn() } as unknown as Session;
  const screen = new SettingsScreen(root, session, { model: () => null, period: () => null } as unknown as ReportState, onOverlayClose);
  const shown = (tab = "", focus = "") => {
    screen.render(tab, focus);
    return root.innerHTML;
  };
  return { shown, screen, session, root };
}

describe("the class of a rule and of a target", () => {
  it("shows as the tag Tapahtumat uses, not as the internal name", () => {
    const { shown } = screenFor({ project: project("own"), revision: 1 });
    setLang("en");
    try {
      for (const tab of ["rules", "targets"]) expect(shown(tab)).toMatch(/<span class="cls cls-menot"[^>]*>Spending</);
    } finally {
      setLang("fi");
    }
  });
});

describe("a rule with a subcategory and no category", () => {
  it("shows the subcategory", () => {
    const p = project("own");
    p.setRules([{ ...p.getRules()[0]!, category: "", subCategory: "lounas" }]);
    const { shown } = screenFor({ project: p, revision: 1 });
    expect(shown("rules")).toContain("<small>lounas</small>");
  });
});

describe("settings screen across projects", () => {
  it("shows the new project's own settings after another project was open", () => {
    const state = { project: project("sample") as Project | null, revision: 1 };
    const { shown } = screenFor(state);
    expect(shown()).toContain("sample");
    // closed and a fresh project opened while another page is shown: the screen is not rendered in between
    state.project = Project.create(SQL);
    state.revision = 3;
    const out = shown();
    // the new project rendered (language-neutral markers), empty: no tab has a count
    expect(out).toContain('data-tab="rules"');
    expect(out).not.toContain('class="count"');
    expect(out).not.toContain("sample");
  });

  it("shows each project's own settings when switching A, B, A", () => {
    const a = project("alpha");
    const b = project("beta");
    const state = { project: a as Project | null, revision: 1 };
    const { shown } = screenFor(state);
    const showsOnly = (own: string, other: string) => {
      const out = shown();
      expect(out).toContain(own);
      expect(out).not.toContain(other);
    };
    showsOnly("alpha", "beta");
    state.project = b;
    state.revision = 2;
    showsOnly("beta", "alpha");
    state.project = a;
    state.revision = 3;
    showsOnly("alpha", "beta");
  });

  it("scrolls to the rule from the address again in the next project", () => {
    const state = { project: project("alpha") as Project | null, revision: 1 };
    const { shown } = screenFor(state);
    shown("rules", "1");
    state.project = project("beta");
    state.revision = 2;
    shown("rules", "1");
    // showRule sets the filter to the rule id; it shows on the next render
    expect(shown("rules", "1")).toContain('value="#1"');
  });
});

describe("unsaved settings edits when the project closes", () => {
  /**
   * A settings screen and a project screen on one project. `edit` leaves an edit unsaved in the
   * screen's draft.
   */
  function setup(sample = false) {
    (globalThis as { location?: unknown }).location = { hash: "#/project" };
    const p = project("alpha");
    const state = { project: p as Project | null, revision: 1, sample, dirty: false, fileName: "a.fire.sqlite", linked: true };
    const { shown, screen } = screenFor(state);
    shown("rules", "7");
    const session = {
      state: state as SessionState,
      close: vi.fn(async () => {
        state.project = null;
      }),
    } as unknown as Session;
    const projectScreen = new ProjectScreen(
      { innerHTML: "", addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement,
      session,
      () => 0,
      screen,
    );
    const edit = () => {
      (screen as unknown as { draft: { defaultOwner: string } }).draft.defaultOwner = "changed";
    };
    const clickClose = async () => {
      const button = { dataset: { a: "close" }, disabled: false };
      (projectScreen as unknown as { onClick(e: unknown): void }).onClick({ target: { closest: () => button } });
      await new Promise((r) => setTimeout(r, 0));
    };
    return { screen, edit, clickClose, session };
  }
  const answer = (yes: boolean) => vi.mocked(ask).mockReset().mockResolvedValue(yes);
  const note = () => (vi.mocked(ask).mock.calls[0]?.[1] as { note?: string } | undefined)?.note ?? "";
  const hash = () => (globalThis as unknown as { location: { hash: string } }).location.hash;

  it("shows no settings note when there are no unsaved edits", async () => {
    const { clickClose } = setup();
    answer(false);
    await clickClose();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(note()).toBe("");
    expect(hash()).toBe("#/project");
  });

  it("adds the note to the one close dialog; cancel goes back to the edits where they were", async () => {
    const { screen, edit, clickClose, session } = setup();
    edit();
    answer(false);
    await clickClose();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(note()).toContain(screen.unsavedNote()!);
    expect(hash()).toBe("#/settings/rules/7");
    expect(session.close).not.toHaveBeenCalled();
    expect(screen.dirty()).toBe(true);
  });

  it("cancel lands on the open item even after the screen redrew itself", async () => {
    const { screen, edit, clickClose } = setup();
    // an edit redraws with no argument: the address of the item must survive it
    (screen as unknown as { render(): void }).render();
    edit();
    answer(false);
    await clickClose();
    expect(hash()).toBe("#/settings/rules/7");
  });

  it("makes the sample dialog danger style when Settings has edits, like the normal close", async () => {
    const { edit, clickClose } = setup(true);
    edit();
    answer(false);
    await clickClose();
    expect((vi.mocked(ask).mock.calls[0]?.[1] as { danger?: boolean }).danger).toBe(true);
  });

  it("closes on confirm and the edits are gone with the project", async () => {
    const { screen, edit, clickClose, session } = setup();
    edit();
    answer(true);
    await clickClose();
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(hash()).toBe("#/");
    expect(screen.dirty()).toBe(false);
  });

  it("uses the same note in the sample's dialog, and stays quiet when clean", async () => {
    const dirty = setup(true);
    dirty.edit();
    answer(false);
    await dirty.clickClose();
    expect(note()).toContain(dirty.screen.unsavedNote()!);
    const clean = setup(true);
    answer(false);
    await clean.clickClose();
    expect(note()).toBe("");
    expect(clean.screen.unsavedNote()).toBeUndefined();
  });

  it("showEdits does nothing when nothing is unsaved", () => {
    const { screen } = setup();
    screen.showEdits();
    expect(hash()).toBe("#/project");
  });
});

describe("new rule from a Luokittelu group", () => {
  const group = { account: "", description: "Korttiosto", info: "Example Oy 1234567-8", amount: -12.5 };

  it("opens the rule editor with the group's description, info and sign filled in", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "#/import/classify");
    const page = shown("rules");
    expect(page).toContain('class="drawer"');
    expect(page).toContain('value="Korttiosto"');
    expect(page).toContain('value="Example Oy 1234567-8"');
    expect(page).toContain('<option value="neg" selected>');
  });

  it("goes back to Luokittelu on Peruuta, with the new rule taken away", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "#/import/classify");
    shown("rules");
    (screen as unknown as { cancelEditor(): void }).cancelEditor();
    expect((globalThis as unknown as { location: { hash: string } }).location.hash).toBe("#/import/classify");
    expect(shown("rules")).not.toContain("Korttiosto");
  });
});

describe("rule editor opened from Luokittelu: staged rows and the way back", () => {
  const group = { account: "", description: "Korttiosto", info: "Example Oy", amount: -12.5 };
  const staged = {
    txId: "t1",
    contentHash: "h1",
    occurrence: 1,
    sourceFile: "f.csv",
    columns: {},
    fields: { date: "2024-03-01", account: "alpha", description: "Korttiosto", info: "Example Oy", amount: -12.5 },
  } as unknown as SourceRow;

  it("lists a staged row that is not in the project in the hit list", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "#/import/classify", [staged]);
    const page = shown("rules");
    expect(page).toContain("Example Oy");
    expect(page).not.toContain("The rule hits no rows");
  });

  it("counts each staged row once and finds staged rows of another group by info alone", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    const other = { ...staged, txId: "t2", fields: { ...staged.fields, description: "Verkkokauppa", info: "Example Oy" } } as SourceRow;
    // the info-only rule (no description) is drafted from the first group; the other group's row has the same info
    screen.startRule({ ...group, description: "" }, "#/import/classify", [staged, other]);
    const page = shown("rules");
    expect(page).toContain("Verkkokauppa");
    expect(page).toContain("(2)");
    expect(page).not.toContain("(4)");
  });

  it("forgets the way back when the editor closes by another route, so a later save stays in Settings", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "#/import/classify", [staged]);
    shown("rules");
    shown("targets");
    expect((screen as unknown as { returnTo: string }).returnTo).toBe("");
  });
});

describe("leaving the tab with the editor open", () => {
  const group = { account: "", description: "Korttiosto", info: "Example Oy", amount: -12.5 };
  const draftOf = (screen: SettingsScreen) => (screen as unknown as { draft: { rules: { id: string; info: string }[] } }).draft;

  it("takes a new item with nothing typed into it away", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "");
    shown("rules");
    expect(draftOf(screen).rules.map((r) => r.id)).toEqual(["1", "2"]);
    shown("targets");
    expect(draftOf(screen).rules.map((r) => r.id)).toEqual(["1"]);
    expect(screen.dirty()).toBe(false);
  });

  it("keeps a new item that something was typed into", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "");
    shown("rules");
    draftOf(screen).rules[1]!.info = "typed";
    shown("targets");
    expect(draftOf(screen).rules.map((r) => r.info)).toEqual(["", "typed"]);
    expect(screen.dirty()).toBe(true);
  });

  it("keeps what was typed into a stored item", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { shown, screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.editRule("1");
    shown("rules");
    draftOf(screen).rules[0]!.info = "typed";
    shown("targets");
    expect(draftOf(screen).rules[0]!.info).toBe("typed");
    expect(screen.dirty()).toBe(true);
  });
});

describe("saving while the project or another tab holds something else", () => {
  const bank = defaultProfile({
    id: "bank",
    name: "bank",
    filePattern: "bank",
    delimiter: ";",
    columns: { date: "Päivä", amount: "Summa", description: ["Saaja"], info: [] },
  });
  interface Inner {
    draft: Draft;
    openEdit: { rules?: number; fixes?: number; targets?: number };
    drawerError: string;
    openEditor(open: () => void): void;
    saveEditor(): void;
    cancelEditor(): void;
    deleteItem(remove: (d: Draft) => void): void;
  }

  /** The screen on a project with a row in a locked month and one in an open month; a change is applied as the session does. */
  function setup() {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/splits" };
    vi.mocked(showToast).mockReset();
    vi.mocked(ask).mockReset();
    const p = project("Eero");
    const file = new TextEncoder().encode("Päivä;Summa;Saaja\n10.1.2024;-5,00;Kauppa\n10.3.2024;-7,00;Kauppa");
    importFile(p, "bank.csv", file, bank);
    rebuildLedger(p);
    const tx = (month: string) => p.getLedger().find((r) => r.month === month && r.txId !== "")!.txId;
    const [locked, open] = [tx("2024-01"), tx("2024-03")];
    setLock(p, "2024-02");
    const state = { project: p as Project | null, revision: 1 };
    const { shown, screen, session } = screenFor(state);
    const change = (fn: (x: Project) => unknown) => {
      const out = fn(p);
      state.revision++;
      return out;
    };
    vi.mocked(session.change).mockImplementation(change as Session["change"]);
    const s = screen as unknown as Inner;
    /** Opens the split editor of the account and types a split into it. */
    const typeSplit = () => {
      shown("splits");
      s.openEditor(() => ((s as unknown as { openAcct: string }).openAcct = "Eero"));
      s.draft.splits.push({ start: "2024-01-01", end: "2024-12-31", account: "Eero", share: 0.5, owner: "Aino" });
    };
    const toast = () => vi.mocked(showToast).mock.calls.map((c) => c[1]);
    return { p, s, state, screen, session, shown, change, typeSplit, toast, locked, open };
  }
  const category = (id: string, txId: string, name: string): Fix => ({ id, txId, category: name });

  it("a split saves, a locked correction left on another tab stays as stored, and a note says so after the save", async () => {
    const { p, s, shown, typeSplit, toast, locked } = setup();
    p.setFixes([category("1", locked, "stored")]);
    shown("fixes");
    s.draft.fixes[0]!.category = "typed";
    typeSplit();
    s.saveEditor();
    expect(showToast).not.toHaveBeenCalled();
    await afterSave();
    expect(p.getSplits()).toHaveLength(1);
    expect(p.getFixes()).toEqual([category("1", locked, "stored")]);
    expect(toast()).toEqual([
      "Korjausten 1 muutoksia ei tallennettu, koska ne koskevat lukittua kuukautta (2024-02 asti). Muu tallennettiin.",
    ]);
  });

  it("an edit to a locked correction in its own editor is refused", async () => {
    const { p, s, session, shown, locked } = setup();
    p.setFixes([category("1", locked, "stored")]);
    shown("fixes");
    s.openEditor(() => (s.openEdit.fixes = 0));
    s.draft.fixes[0]!.category = "typed";
    s.saveEditor();
    await afterSave();
    expect(s.drawerError).toBe("Korjaukset 1 koskevat lukittua kuukautta (2024-02 asti). Poista lukitus ensin.");
    expect(session.change).not.toHaveBeenCalled();
    expect(p.getFixes()).toEqual([category("1", locked, "stored")]);
  });

  it("corrections stored while the split editor was open are all kept, of a locked and of an open month", async () => {
    const { p, s, typeSplit, toast, locked, open } = setup();
    typeSplit();
    const stored = [category("9", locked, "a"), category("10", open, "b")];
    p.setFixes(stored);
    s.saveEditor();
    await afterSave();
    expect(p.getFixes()).toEqual(stored);
    expect(p.getSplits()).toHaveLength(1);
    // nothing was left out, so no note
    expect(toast()).toEqual([]);
  });

  it("a correction made on Tapahtumat after a visit to Asetukset is no unsaved edit, and the next save keeps it", async () => {
    const { p, s, screen, change, shown, typeSplit, open } = setup();
    shown("splits");
    change((x) => x.setFixes([category("1", open, "b")]));
    expect(screen.dirty()).toBe(false);
    typeSplit();
    s.saveEditor();
    await afterSave();
    expect(p.getFixes()).toEqual([category("1", open, "b")]);
  });

  it("Peruuta keeps a correction stored while the editor was open", () => {
    const { p, s, screen, change, shown, typeSplit, open } = setup();
    typeSplit();
    change((x) => x.setFixes([category("1", open, "b")]));
    shown("splits");
    vi.mocked(ask).mockReturnValue({ then: (f: (yes: boolean) => void) => f(true) } as unknown as Promise<boolean>);
    s.cancelEditor();
    expect(s.draft.fixes).toEqual(p.getFixes());
    expect(s.draft.splits).toEqual([]);
    expect(screen.dirty()).toBe(false);
  });

  it("a new correction whose number was taken meanwhile gets the next one, still open in the editor", async () => {
    const { p, s, change, shown, locked, open } = setup();
    shown("fixes");
    s.openEditor(() => {
      s.draft.fixes.push(category("1", open, "mine"));
      s.openEdit.fixes = 0;
    });
    change((x) => x.setFixes([category("1", locked, "stored")]));
    shown("fixes");
    expect(s.openEdit.fixes).toBe(1);
    s.draft.fixes[1]!.category = "mine, more";
    s.saveEditor();
    await afterSave();
    expect(p.getFixes()).toEqual([category("1", locked, "stored"), category("2", open, "mine, more")]);
  });

  /** A new target opened on its tab; with `name`, that is typed into it (its dates stay empty). */
  function newTarget(s: Inner, shown: (tab: string) => string, name = "") {
    shown("targets");
    s.openEditor(() => {
      s.draft.targets.push({ ...s.draft.targets[0]!, name: "", start: "", end: "" });
      s.openEdit.targets = 1;
    });
    if (name) s.draft.targets[1]!.name = name;
  }
  const group = { account: "", description: "Korttiosto", info: "Example Oy", amount: -12.5 };

  it("a new target left untouched does not block a rule started or opened from Luokittelu", async () => {
    for (const start of ["new", "stored"]) {
      const { p, s, screen, shown, toast } = setup();
      newTarget(s, shown);
      if (start === "new") screen.startRule(group, "#/import/classify");
      else screen.editRule("1", "#/import/classify");
      s.draft.rules.at(-1)!.class = "tulot";
      s.saveEditor();
      await afterSave();
      expect(s.drawerError).toBe("");
      expect(p.getRules().at(-1)!.class).toBe("tulot");
      expect(p.getTargets()).toHaveLength(1);
      expect(toast()).toEqual([]);
    }
  });

  it("a new target with a name typed stays unsaved in the draft, and a rule saves past it with a note", async () => {
    const { p, s, screen, shown, toast } = setup();
    newTarget(s, shown, "Loma");
    screen.startRule(group, "#/import/classify");
    s.draft.rules.at(-1)!.class = "menot";
    s.saveEditor();
    await afterSave();
    // the target is not saved, so nothing is asked about other edits
    expect(ask).not.toHaveBeenCalled();
    expect(p.getRules()).toHaveLength(2);
    expect(p.getTargets()).toHaveLength(1);
    expect(toast()).toEqual(["Keskeneräisiä uusia kohteita ei tallennettu: Tavoitteet (1). Täydennä tai poista ne. Muu tallennettiin."]);
    shown("targets");
    expect(s.draft.targets.map((x) => x.name)).toEqual(["Eero", "Loma"]);
    expect(screen.dirty()).toBe(true);
  });

  it("a half-made item a save left out counts as unsaved before Asetukset is drawn again, until its project closes", async () => {
    const { s, screen, shown, state } = setup();
    newTarget(s, shown, "Loma");
    screen.startRule(group, "#/import/classify");
    s.draft.rules.at(-1)!.class = "menot";
    s.saveEditor();
    await afterSave();
    expect(screen.dirty()).toBe(true);
    expect(screen.unsavedNote()).toBe("Asetusten tallentamattomat muokkaukset menetetään.");
    state.project = project("Aino");
    expect(screen.dirty()).toBe(false);
  });

  it("Poista on another item goes past a half-made one, which stays; Poista on itself takes it away", async () => {
    const { p, s, screen, shown } = setup();
    newTarget(s, shown, "Loma");
    shown("rules");
    vi.mocked(ask).mockResolvedValue(true);
    s.deleteItem((d) => d.rules.splice(0, 1));
    await afterSave();
    expect(vi.mocked(ask).mock.calls[0]![1]).not.toHaveProperty("note");
    expect(p.getRules()).toEqual([]);
    shown("targets");
    expect(s.draft.targets).toHaveLength(2);
    s.deleteItem((d) => d.targets.splice(1, 1));
    await afterSave();
    shown("targets");
    expect(s.draft.targets).toHaveLength(1);
    expect(screen.dirty()).toBe(false);
  });

  it("shows no note when the save of a rule is answered no, and the note after a yes", async () => {
    for (const yes of [false, true]) {
      const { p, s, screen, shown, toast, locked } = setup();
      p.setFixes([category("1", locked, "stored")]);
      shown("fixes");
      s.draft.fixes[0]!.category = "typed";
      s.draft.defaultOwner = "Aino";
      screen.editRule("1", "#/import/classify");
      s.draft.rules[0]!.class = "tulot";
      vi.mocked(ask).mockResolvedValue(yes);
      s.saveEditor();
      await afterSave();
      expect(ask).toHaveBeenCalledTimes(1);
      expect(toast()).toHaveLength(yes ? 1 : 0);
      expect(p.getSettings().defaultOwner).toBe(yes ? "Aino" : "Eero");
    }
  });
});

describe("saving a rule made from Luokittelu", () => {
  const group = { account: "", description: "Korttiosto", info: "Example Oy", amount: -12.5 };

  /** A screen with the new rule open and filled in (a class is required to save). */
  function open(unsavedEdit: boolean) {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const p = project("alpha");
    const { shown, screen, session } = screenFor({ project: p, revision: 1 });
    shown("rules");
    const draft = () => (screen as unknown as { draft: { defaultOwner: string; rules: { class: string }[] } }).draft;
    // an unsaved edit elsewhere in Settings
    if (unsavedEdit) draft().defaultOwner = "changed";
    screen.startRule(group, "#/import/classify");
    shown("rules");
    draft().rules.at(-1)!.class = "menot";
    const save = () => (screen as unknown as { saveEditor(): void }).saveEditor();
    return { save, session };
  }
  const hash = () => (globalThis as unknown as { location: { hash: string } }).location.hash;

  it("asks first, naming the other unsaved edits, and saves nothing on no", async () => {
    const { save, session } = open(true);
    vi.mocked(ask).mockReset().mockResolvedValue(false);
    save();
    await new Promise((r) => setTimeout(r, 0));
    expect(ask).toHaveBeenCalledTimes(1);
    expect((vi.mocked(ask).mock.calls[0]?.[1] as { note?: string }).note).toBe("Myös muut tallentamattomat muutokset tallennetaan.");
    expect(session.change).not.toHaveBeenCalled();
    expect(hash()).toBe("#/settings/rules");
  });

  it("saves and goes back to Luokittelu on yes", async () => {
    const { save, session } = open(true);
    vi.mocked(ask).mockReset().mockResolvedValue(true);
    save();
    await afterSave();
    expect(session.change).toHaveBeenCalledTimes(1);
    expect(hash()).toBe("#/import/classify");
  });

  it("saves and goes back without asking when nothing else is unsaved", async () => {
    const { save, session } = open(false);
    vi.mocked(ask).mockReset();
    save();
    await afterSave();
    expect(ask).not.toHaveBeenCalled();
    expect(session.change).toHaveBeenCalledTimes(1);
    expect(hash()).toBe("#/import/classify");
  });
});

describe("rule editor drawn over Luokittelu", () => {
  const group = { account: "", description: "Korttiosto", info: "Example Oy", amount: -12.5 };
  const row = (txId: string, description: string) =>
    ({
      txId,
      contentHash: txId,
      occurrence: 1,
      sourceFile: "f.csv",
      columns: {},
      fields: { date: "2024-03-01", account: "alpha", description, info: "Example Oy", amount: -12.5 },
    }) as unknown as SourceRow;
  const hit = row("t1", "Korttiosto");
  const miss = row("t2", "Verkkokauppa");
  const waiting = [
    { key: "alpha|korttiosto", rows: [hit] },
    { key: "alpha|verkkokauppa", rows: [miss] },
  ];

  it("draws only the drawer, with the waiting rows first and what the rule leaves of them", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/import/classify" };
    const { screen, root } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "#/import/classify", [hit, miss], { waiting, overlay: true });
    expect(screen.ruleOverlay).toBe(true);
    screen.render();
    const page = root.innerHTML;
    expect(page).toContain('class="drawer"');
    expect(page).not.toContain('role="tablist"');
    expect(page).toContain("Luokittelua odottaa nyt 2 riviä 2 ryhmässä.");
    expect(page).toContain("Tämän säännön jälkeen jää 1 riviä 1 ryhmässä.");
    expect(page).toContain("Sääntö luokittelee nämä luokittelua odottavat rivit (1)");
  });

  it("moves to the Asetukset page when that is shown, the editor still open", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { screen, shown } = screenFor({ project: project("alpha"), revision: 1 });
    screen.startRule(group, "#/import/classify", [hit], { waiting, overlay: true });
    const page = shown("rules");
    expect(screen.ruleOverlay).toBe(false);
    expect(page).toContain('role="tablist"');
    expect(page).toContain('class="drawer"');
  });

  it("hands the saved rule to the page that asked, then lets it redraw", async () => {
    (globalThis as { location?: unknown }).location = { hash: "#/import/classify" };
    const closed = vi.fn();
    const saved = vi.fn();
    const { screen, session } = screenFor({ project: project("alpha"), revision: 1 }, closed);
    screen.startRule(group, "#/import/classify", [hit], { waiting, overlay: true, onSaved: saved });
    screen.render();
    (screen as unknown as { draft: { rules: { class: string }[] } }).draft.rules.at(-1)!.class = "menot";
    vi.mocked(ask).mockReset();
    (screen as unknown as { saveEditor(): void }).saveEditor();
    await afterSave();
    expect(session.change).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ description: "Korttiosto", class: "menot" }));
    expect(screen.ruleOverlay).toBe(false);
    await Promise.resolve();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("says a saved rule is in force, and an edited one will be", () => {
    (globalThis as { location?: unknown }).location = { hash: "#/settings/rules" };
    const { screen, shown } = screenFor({ project: project("alpha"), revision: 1 });
    const own = row("t3", "alpha");
    // the project's rule 1 (account and description "alpha"), with a row it hits counted alongside
    screen.startRule(group, "", [own]);
    const s = screen as unknown as { openEdit: { rules?: number }; draft: { rules: { description: string }[] } };
    s.draft.rules.pop();
    s.openEdit = { rules: 0 };
    expect(shown("rules")).toContain("Sääntö on voimassa näillä riveillä (1)");
    s.draft.rules[0]!.description = "alph";
    expect(shown("rules")).toContain("Sääntö tulee voimaan näillä riveillä (1)");
  });
});

describe("a saved rule opened from Luokittelu", () => {
  it("opens rule 1 over the page, and Peruuta keeps it as it was", async () => {
    (globalThis as { location?: unknown }).location = { hash: "#/import/classify" };
    const closed = vi.fn();
    const { screen, root } = screenFor({ project: project("alpha"), revision: 1 }, closed);
    screen.editRule("1", "#/import/classify", [], { waiting: [], overlay: true });
    expect(screen.ruleOverlay).toBe(true);
    screen.render();
    expect(root.innerHTML).toContain("Luokittelusääntö 1");
    expect(root.innerHTML).not.toContain('role="tablist"');
    (screen as unknown as { cancelEditor(): void }).cancelEditor();
    await Promise.resolve();
    expect(closed).toHaveBeenCalledTimes(1);
    expect((screen as unknown as { draft: { rules: unknown[] } }).draft.rules).toHaveLength(1);
  });

  it("saves an edit without asking when nothing else is unsaved", async () => {
    (globalThis as { location?: unknown }).location = { hash: "#/import/classify" };
    const { screen, session } = screenFor({ project: project("alpha"), revision: 1 });
    screen.editRule("1", "#/import/classify", [], { waiting: [], overlay: true });
    screen.render();
    (screen as unknown as { draft: { rules: { amount: string }[] } }).draft.rules[0]!.amount = "pos";
    vi.mocked(ask).mockReset();
    (screen as unknown as { saveEditor(): void }).saveEditor();
    await afterSave();
    expect(ask).not.toHaveBeenCalled();
    expect(session.change).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a rule that is gone", () => {
    const { screen } = screenFor({ project: project("alpha"), revision: 1 });
    screen.editRule("9", "#/import/classify", [], { overlay: true });
    expect(screen.ruleOverlay).toBe(false);
  });
});

describe("Luokat", () => {
  it("shows the migration step for a project without a category list, and the tree once it has one", () => {
    const p = project("alpha");
    const state = { project: p as Project | null, revision: 1 };
    const { shown } = screenFor(state);
    let out = shown("categories");
    expect(out).toContain('data-act="catMigrate"');
    expect(out).not.toContain('data-act="catRename"');
    p.setSettings({ categories: migrationList(p, RESERVED_PATHS) });
    state.revision = 2;
    out = shown("categories");
    expect(out).not.toContain('data-act="catMigrate"');
    expect(out).toContain("catRename");
    // reserved names are locked: no buttons, a lock
    expect(out).toContain('class="cat-lock"');
  });

  it("reads the rules again after a rename, so the old names do not show as unsaved edits", async () => {
    const p = project("alpha");
    p.setSettings({ categories: migrationList(p, RESERVED_PATHS) });
    const state = { project: p as Project | null, revision: 1 };
    const { shown, screen, session } = screenFor(state);
    vi.mocked(session.change).mockImplementation(((fn: (x: Project) => unknown) => {
      fn(p);
      state.revision++;
    }) as Session["change"]);
    shown("categories");
    vi.mocked(askText).mockResolvedValueOnce("beta");
    vi.mocked(ask).mockResolvedValueOnce(true);
    const node = JSON.stringify({ class: "menot", category: "alpha", subCategory: "" });
    (screen as unknown as { categoryAction(act: string, b: unknown): void }).categoryAction("catRename", { dataset: { node } });
    await vi.waitFor(() => expect(p.getRules()[0]?.category).toBe("beta"));
    expect(shown("rules")).toContain("beta");
    expect(screen.dirty()).toBe(false);
  });

  it("says the name is missing when the new name is only spaces, and renames nothing", async () => {
    setLang("en");
    const p = project("alpha");
    p.setSettings({ categories: migrationList(p, RESERVED_PATHS) });
    const state = { project: p as Project | null, revision: 1 };
    const { shown, screen, session } = screenFor(state);
    shown("categories");
    vi.mocked(askText).mockResolvedValueOnce("   ");
    const node = JSON.stringify({ class: "menot", category: "alpha", subCategory: "" });
    (screen as unknown as { categoryAction(act: string, b: unknown): void }).categoryAction("catRename", { dataset: { node } });
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith("The name is missing.", "", undefined, "warn"));
    expect(session.change).not.toHaveBeenCalled();
    expect(p.getRules()[0]?.category).toBe("alpha");
    setLang("fi");
  });
});
