// Tab strips that scroll sideways on a phone: after a render, bring the selected tab into view.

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
}
