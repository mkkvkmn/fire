// App entry point: the shell (sidebar, sample banner, status) with a hash router over the screens.
// #/overview, #/rows, #/project, #/import/<step>, #/settings; the welcome screen when no project is open.
import { ask } from "./ui/dialog";
import { FLOW_STEPS, ImportFlow, type FlowStep } from "./app/importFlow";
import { ReportState, type Drill } from "./app/reportState";
import { Session } from "./app/session";
import { ImportScreen } from "./screens/import/importScreen";
import { ProjectScreen } from "./screens/projectScreen";
import { RowsScreen } from "./screens/reports/rows";
import { OverviewScreen } from "./screens/reports/overview";
import { SettingsScreen } from "./screens/settingsScreen";
import { WelcomeScreen } from "./screens/welcome";
import { CHART_WIDTH, chartWidth, installChartLegends, installChartTooltips, redrawOnResize } from "./ui/charts";
import { html } from "./ui/html";
import { otherTabBanner, sampleBanner, sidebar, type Route, type ShellContext } from "./ui/shell";
import { watchOtherTab } from "./storage/otherTab";
import { getLang, setLang, t, type Lang } from "./ui/texts";
import { showToast } from "./ui/toast";
import { trapDrawerFocus } from "./ui/drawer";
import "./style.css";

const LANG_KEY = "fire.lang";

function storedLang(): Lang | null {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return v === "fi" || v === "en" ? v : null;
  } catch {
    return null;
  }
}

function storeLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // per-viewer convenience only
  }
}

const ROUTES: Route[] = ["welcome", "project", "overview", "rows", "import", "settings"];
/** Old addresses from v3 before the new layout. */
const ALIASES: Record<string, string> = { summary: "overview", flows: "overview", wealth: "overview", review: "import/classify" };

function parseHash(): { route: Route; step: FlowStep; rest: string } {
  const parts = location.hash.replace(/^#\/?/, "").split("/");
  const head = parts[0] ?? "";
  const alias = ALIASES[head];
  if (alias) {
    location.replace(`#/${alias}`);
    return parseHash();
  }
  const open = session.state.project !== null;
  let route: Route = (ROUTES as string[]).includes(head) ? (head as Route) : open ? "overview" : "welcome";
  if (!open) route = "welcome";
  else if (route === "welcome") route = "overview";
  const step = (FLOW_STEPS as string[]).includes(parts[1] ?? "") ? (parts[1] as FlowStep) : "files";
  return { route, step, rest: parts.slice(2).join("/") };
}

// An exception that nothing caught: say so instead of leaving a blank or stale screen. Nothing is reported anywhere.
let crashShown = false;
function crashed(): void {
  if (crashShown) return;
  crashShown = true;
  showToast(t("crashTitle"), t("crashBody"), undefined, "warn");
  setTimeout(() => (crashShown = false), 30000);
}
// Only events that carry a thrown value: browser notices such as the ResizeObserver loop note have none.
window.addEventListener("error", (e) => {
  if (e.error !== null && e.error !== undefined) crashed();
});
window.addEventListener("unhandledrejection", crashed);

// an open editor drawer keeps the keyboard inside it (every screen's drawer, see ui/drawer.ts)
trapDrawerFocus();

const app = document.querySelector<HTMLDivElement>("#app")!;
const session = new Session();
const flow = new ImportFlow(session);
// Finnish is the default: the app is made for Finnish bank and broker files. The choice made with the language button is kept.
setLang(storedLang() ?? "fi");

app.innerHTML = `
  <div class="shell" data-shell-root>
    <aside class="side"></aside>
    <main class="main"><div class="page">
      <div data-banner></div>
      <div id="status" role="status" aria-live="polite"></div>
      <div id="screen-project" class="screen"></div>
      <div id="screen-overview" class="screen"></div>
      <div id="screen-rows" class="screen"></div>
      <div id="screen-import" class="screen"></div>
      <div id="screen-settings" class="screen"></div>
    </div></main>
  </div>
  <main class="bare" id="screen-welcome" hidden></main>
`;

const el = (id: string) => app.querySelector<HTMLElement>(`#${id}`)!;
const shellRoot = app.querySelector<HTMLElement>("[data-shell-root]")!;
const side = app.querySelector<HTMLElement>(".side")!;
const banner = app.querySelector<HTMLElement>("[data-banner]")!;
const status = el("status");

const welcome = new WelcomeScreen(el("screen-welcome"), session, flow);
const reports = new ReportState(session);
const settingsScreen = new SettingsScreen(el("screen-settings"), session, reports, () => render());
const importScreen = new ImportScreen(el("screen-import"), session, flow, settingsScreen);
const overview = new OverviewScreen(el("screen-overview"), reports);
const rowsScreen = new RowsScreen(el("screen-rows"), reports, session);
const projectScreen = new ProjectScreen(el("screen-project"), session, () => flow.staging.files.length, settingsScreen);
installChartTooltips(app);

/** Saves the project file. Added files that are not imported yet are not part of it: say so. */
function save(): void {
  void session.save().then(() => {
    if (!flow.staging.empty) showToast(t("stateStaged"), t("stagedSaveBody"), { href: "#/import/fixes", label: t("importRows") }, "warn");
  });
}

// Every clickable number opens Tapahtumat with the rows behind it.
app.addEventListener("click", (e) => {
  const target = e.target as Element;
  const drill = target.closest?.("[data-drill]");
  if (drill) {
    try {
      reports.openRows(JSON.parse(drill.getAttribute("data-drill") ?? "") as Drill);
    } catch {
      // ignore a malformed payload
    }
    return;
  }
  const b = target.closest?.<HTMLButtonElement>("button[data-shell]");
  if (!b || b.disabled) return;
  switch (b.dataset.shell) {
    case "save":
      save();
      break;
    case "lang": {
      const lang: Lang = getLang() === "fi" ? "en" : "fi";
      setLang(lang);
      storeLang(lang);
      render();
      break;
    }
    case "endSample": {
      const edits = settingsScreen.unsavedNote();
      void ask(t("confirmLeaveSample"), { ok: t("bannerStartOwn"), danger: edits !== undefined, note: edits }).then(async (yes) => {
        if (!yes) return settingsScreen.showEdits();
        await session.close();
        location.hash = "#/";
      });
      break;
    }
  }
});

// Esc closes the information bubble the focus opened, and nothing else (capture: before a drawer around it).
window.addEventListener(
  "keydown",
  (e) => {
    const el = document.activeElement;
    if (e.key !== "Escape" || !(el instanceof HTMLElement) || !el.matches(".info-pop")) return;
    e.preventDefault();
    el.blur();
  },
  true,
);

// Ctrl+S saves the project file.
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && session.state.project && !session.state.sample) {
    e.preventDefault();
    save();
  }
});

// Added files wait in memory until Tuo rivit: the browser asks before a reload or a closed tab drops them.
// Not for the sample: nothing of it is kept, and the guided files are staged again after a reload.
// Unsaved Settings edits count for the sample too: a reload drops them.
window.addEventListener("beforeunload", (e) => {
  if ((!flow.staging.empty && !session.state.sample) || settingsScreen.dirty()) e.preventDefault();
});

let chartsAt = 0;
function renderOverview(): void {
  chartsAt = chartWidth(CHART_WIDTH);
  overview.render();
}
installChartLegends(app, renderOverview);

/** True while a tab that was opened before this one has the app open (watchOtherTab). */
let otherTabOpen = false;

/** The banners over every screen of an open project. Drawn alone when another tab opens or closes: a form on the page keeps its input. */
function drawBanner(): void {
  banner.innerHTML = (otherTabOpen ? otherTabBanner() : "") + (session.state.sample ? sampleBanner(flow.guided) : "");
}

function render(): void {
  const { route, step, rest } = parseHash();
  document.documentElement.lang = getLang();
  const s = session.state;
  const bare = route === "welcome";
  shellRoot.hidden = bare;
  el("screen-welcome").hidden = !bare;
  if (bare) {
    welcome.render();
  } else {
    const ctx: ShellContext = {
      route,
      step,
      state: s,
      counts: flow.data().counts,
      staged: !flow.staging.empty,
      hasRows: (s.project?.counts().rawRows ?? 0) > 0,
      settingsTab: settingsScreen.currentTab,
    };
    side.innerHTML = sidebar(ctx);
    drawBanner();
    status.innerHTML = s.error
      ? html`<div class="note err">${t("errorPrefix")}: ${s.error}</div>`
      : s.busy
        ? html`<div class="muted small">${t("busy")}</div>`
        : "";
    for (const r of ROUTES) if (r !== "welcome") el(`screen-${r}`).hidden = r !== route;
    // a rule editor opened from Luokittelu is drawn over it: Asetukset shows only its drawer
    const ruleOverlay = route === "import" && step === "classify" && settingsScreen.ruleOverlay;
    if (ruleOverlay) el("screen-settings").hidden = false;
    if (route === "overview") renderOverview();
    else if (route === "rows") rowsScreen.render();
    else if (route === "project") projectScreen.render();
    else if (route === "import") {
      importScreen.render(ctx, rest);
      if (ruleOverlay) settingsScreen.render();
    } else settingsScreen.render(location.hash.split("/")[2] ?? "", decodeURIComponent(location.hash.split("/")[3] ?? ""));
  }
  const name = s.project ? s.fileName || s.project.getSettings().projectName || t("unsavedProject") : "";
  document.title = s.project ? `${s.dirty ? "* " : ""}${name} - ${t("appTitle")}` : t("appTitle");
}

window.addEventListener("hashchange", () => {
  if (parseHash().route !== "rows") reports.drill = null;
  render();
  window.scrollTo({ top: 0 });
});
// the charts are drawn for the page width: draw them again when it changes enough to see in their text (a rotated phone, a
// resized window). Only the Dashboard: other screens hold typed input.
window.addEventListener("resize", () => {
  if (Math.abs(chartWidth(CHART_WIDTH) - chartsAt) > 40 && redrawOnResize(parseHash().route, document.activeElement)) renderOverview();
});
reports.subscribe(() => render());
flow.subscribe(() => render());
let lastProject: unknown = null;
let restoring = true;
let lastRevision = -1;
let riskShown = false;
watchOtherTab((open) => {
  otherTabOpen = open;
  drawBanner();
});

session.subscribe((s) => {
  if (s.storageAtRisk && !riskShown) {
    riskShown = true;
    showToast(t("storageAtRiskTitle"), t("storageAtRiskBody"), undefined, "warn");
  }
  if (s.project !== lastProject) {
    lastProject = s.project;
    flow.reset();
    // A project brings the member and period it was last looked at with. One that has none: the
    // project restored by session.init keeps what this browser stored; every later change (open,
    // close, sample, new) clears it.
    reports.projectChanged(!restoring);
    if (!restoring) overview.projectChanged();
    rowsScreen.projectChanged();
    // a project from before the category list: its migration step waits on Asetukset > Luokat
    if (s.project && s.project.getSettings().categories === null)
      showToast(t("catMigrateTitle"), t("catMigrateToastBody"), { href: "#/settings/categories", label: t("catMigrateLink") }, "warn");
    // A guided sample project whose staged files were lost in a reload: stage them again.
    const files = session.guidedFiles();
    if (files.length > 0 && s.project) {
      flow.staging.add(s.project, files);
      flow.guided = true;
    }
  } else if (s.revision !== lastRevision) {
    flow.restage();
  }
  lastRevision = s.revision;
  render();
});
render();
void session.init().finally(() => {
  restoring = false;
});
