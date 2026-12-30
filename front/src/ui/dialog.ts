// In-app dialogs instead of window.confirm and window.prompt: they match the app's look and keep
// working where the browser blocks native dialogs. Both return a promise. The answer comes from
// the button click or Esc directly, not from the dialog's close event (which some embedded
// browsers deliver late or not at all).
import { html, raw } from "./html";
import { t } from "./texts";

/** What a dialog was closed with: the first text input's value ("" without one), and every named field's. */
interface Answer {
  text: string;
  fields: Record<string, string>;
}

/**
 * Opens a modal dialog; resolves its fields' values on OK, or null. `setup` wires the body's own
 * controls (a list under a field) before the dialog opens.
 */
function open(body: string, okLabel: string, danger: boolean, setup?: (d: HTMLElement) => void): Promise<Answer | null> {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "app-dialog";
    d.innerHTML = html`<form>
      ${raw(body)}
      <div class="actions">
        <span class="grow"></span><button type="button" data-d="cancel" class="ghost">${t("cancel")}</button>
        <button type="submit" data-d="ok" class="${danger ? "primary danger-fill" : "primary"}">${okLabel}</button>
      </div>
    </form>`;
    document.body.append(d);
    // first, so that a list that closes on Esc has handled the key before the dialog sees it
    setup?.(d);
    let done = false;
    const finish = (value: Answer | null) => {
      if (done) return;
      done = true;
      if (d.open) d.close();
      d.remove();
      resolve(value);
    };
    const input = d.querySelector<HTMLInputElement>("input");
    d.querySelector("form")!.addEventListener("submit", (e) => {
      e.preventDefault();
      if (input && !input.value.trim()) return;
      const fields: Record<string, string> = {};
      for (const el of d.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[name]")) fields[el.name] = el.value;
      finish({ text: input?.value ?? "", fields });
    });
    d.querySelector('[data-d="cancel"]')!.addEventListener("click", () => finish(null));
    d.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        // a list open under a field took the key: it closed, the dialog stays
        if (e.defaultPrevented) return;
        e.preventDefault();
        finish(null);
      }
    });
    d.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(null);
    });
    d.showModal();
    // A destructive question starts on Cancel, so Enter never removes work by accident.
    (
      d.querySelector<HTMLElement>("form select, form input") ??
      d.querySelector<HTMLButtonElement>(danger ? '[data-d="cancel"]' : '[data-d="ok"]')
    )?.focus();
  });
}

/** Asks a yes/no question. Resolves true when the user confirms. `note` is a warning shown as its own paragraph. */
export async function ask(message: string, opts: { ok?: string; danger?: boolean; note?: string } = {}): Promise<boolean> {
  const note = opts.note ? html`<p class="warn-text">${opts.note}</p>` : "";
  return (
    (await open(
      html`<p>${message}</p>
        ${raw(note)}`,
      opts.ok ?? t("ok"),
      opts.danger ?? false,
    )) !== null
  );
}

/** Asks for one line of text. Resolves the trimmed text, or null when cancelled or empty. */
export async function askText(label: string, value = ""): Promise<string | null> {
  const v =
    (
      await open(html`<label class="field">${label}<input name="v" value="${value}" autocomplete="off" /></label>`, t("ok"), false)
    )?.text.trim() ?? "";
  return v || null;
}

/**
 * Asks for several fields at once: `body` is their markup, each with a `name`. The first text input
 * must have a value. Resolves the values by name (as typed), or null when cancelled.
 */
export async function askFields(
  body: string,
  setup?: (d: HTMLElement) => void,
  opts: { ok?: string } = {},
): Promise<Record<string, string> | null> {
  return (await open(body, opts.ok ?? t("ok"), false, setup))?.fields ?? null;
}
