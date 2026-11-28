// Tab strips: one tab markup, arrow keys between tabs, and on a phone the selected tab scrolled into view after a render.
import { html, raw } from "./html";

/** Where to scroll a strip so the selected tab is centred, clamped to the strip's scroll range. Pure, for the test. */
export function scrollLeftFor(
  strip: { width: number; scrollWidth: number; scrollLeft: number },
  tab: { left: number; width: number },
): number {
  const target = strip.scrollLeft + tab.left - (strip.width - tab.width) / 2;
  return Math.max(0, Math.min(strip.scrollWidth - strip.width, Math.round(target)));
}

/** Scrolls each `.tabs` strip under root to its selected tab. It sets scrollLeft on the strip only, so the page does not jump. */
export function showSelectedTabs(root: HTMLElement): void {
  for (const strip of root.querySelectorAll<HTMLElement>(".tabs")) {
    const tab = strip.querySelector<HTMLElement>('[aria-selected="true"], .on');
    if (!tab || strip.scrollWidth <= strip.clientWidth) continue;
    const s = strip.getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    strip.scrollLeft = scrollLeftFor(
      { width: strip.clientWidth, scrollWidth: strip.scrollWidth, scrollLeft: strip.scrollLeft },
      { left: r.left - s.left, width: r.width },
    );
  }
  focusPickedTab(root);
}

/** One tab of a tab strip: its selected state for screen readers, and in the Tab order only when selected (arrow keys move inside the strip). `data` is the data-attribute name; `before` and `after` are markup (an icon, a count). */
export function tabButton(o: { data: string; id: string; selected: boolean; label: string; before?: string; after?: string }): string {
  return html`<button
    type="button"
    role="tab"
    class="${o.selected ? "on" : ""}"
    aria-selected="${String(o.selected)}"
    tabindex="${o.selected ? "0" : "-1"}"
    data-${raw(o.data)}="${o.id}"
  >
    ${raw(o.before ?? "")}${o.label}${raw(o.after ?? "")}
  </button>`;
}

/** The tab an arrow key moves to in a strip of n tabs (wrapping), or null for any other key. Pure, for the test. */
export function nextTabIndex(i: number, n: number, key: string): number | null {
  if (key === "ArrowRight") return (i + 1) % n;
  if (key === "ArrowLeft") return (i - 1 + n) % n;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return null;
}

/** The tab picked by a key, as its data attribute and value: it gets the focus once it is drawn as selected. */
let refocus: { attr: string; id: string } | null = null;

/** Arrow keys, Home and End select the next tab in every tab strip under root, as a click does (WAI-ARIA tabs). */
export function bindTabKeys(root: HTMLElement): void {
  root.addEventListener("keydown", (e) => {
    const tab = (e.target as HTMLElement).closest?.<HTMLElement>('[role="tab"]');
    const list = tab?.closest('[role="tablist"]');
    if (!tab || !list) return;
    const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
    const to = nextTabIndex(tabs.indexOf(tab), tabs.length, e.key);
    if (to === null) return;
    e.preventDefault();
    const next = tabs[to]!;
    const attr = [...next.attributes].find((a) => a.name.startsWith("data-"));
    refocus = attr ? { attr: attr.name, id: attr.value } : null;
    next.click();
    // a screen that redraws at once is done now; one that waits for the address focuses in showSelectedTabs
    focusPickedTab(root);
  });
}

function focusPickedTab(root: HTMLElement): void {
  if (!refocus) return;
  const picked = root.querySelector<HTMLElement>(`[role="tab"][aria-selected="true"][${refocus.attr}="${CSS.escape(refocus.id)}"]`);
  if (!picked) return;
  picked.focus();
  refocus = null;
}
