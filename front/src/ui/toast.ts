// A toast in the bottom right corner. A done toast closes itself after a while (a bar shows the time
// left) and waits while it is hovered or focused; a warning stays until it is closed.
import { html, raw } from "./html";
import { icon, type IconName } from "./icons";
import { t } from "./texts";

/** How long a done toast stays; the bar's animation in style.css (.toast .timer) has the same length. */
const DONE_MS = 8000;

/** A timeout that can stop and go on later with the time it had left. */
export function pausableTimeout(ms: number, done: () => void): { pause(): void; resume(): void } {
  let left = ms;
  let since = 0;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const resume = () => {
    if (handle !== undefined) return;
    since = Date.now();
    handle = setTimeout(done, left);
  };
  const pause = () => {
    if (handle === undefined) return;
    clearTimeout(handle);
    handle = undefined;
    left -= Date.now() - since;
  };
  resume();
  return { pause, resume };
}

export function showToast(title: string, body: string, link?: { href: string; label: string }, kind: "done" | "warn" = "done"): void {
  document.querySelector(".toast")?.remove();
  const el = document.createElement("div");
  el.className = kind === "warn" ? "toast warn" : "toast";
  const ic: IconName = kind === "warn" ? "alert" : "check";
  el.setAttribute("role", "status");
  el.innerHTML = html`${raw(icon(ic))}
    <div>
      <b>${title}</b>
      <div class="small">${body}</div>
      ${raw(link ? html`<a class="small" href="${link.href}">${link.label}</a>` : "")}
    </div>
    <button type="button" class="sm ghost" aria-label="${t("close")}">${raw(icon("x"))}</button
    >${raw(kind === "done" ? '<i class="timer"></i>' : "")}`;
  document.body.append(el);
  const close = () => el.remove();
  el.querySelector("button")!.addEventListener("click", close);
  el.querySelector("a")?.addEventListener("click", close);
  if (kind === "warn") return;
  const timer = pausableTimeout(DONE_MS, close);
  // the toast waits while the pointer is on it or focus is inside it (WCAG 2.2.1)
  const held = new Set<string>();
  const hold = (why: string, on: boolean) => {
    if (on) held.add(why);
    else held.delete(why);
    el.classList.toggle("paused", held.size > 0);
    if (held.size > 0) timer.pause();
    else timer.resume();
  };
  el.addEventListener("mouseenter", () => hold("pointer", true));
  el.addEventListener("mouseleave", () => hold("pointer", false));
  el.addEventListener("focusin", () => hold("focus", true));
  el.addEventListener("focusout", (e) => {
    if (!el.contains((e as FocusEvent).relatedTarget as Node | null)) hold("focus", false);
  });
}
