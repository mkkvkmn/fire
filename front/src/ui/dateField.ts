// Date fields in the user's language. The browser's own date input shows its own locale's format
// (12/31/2026 in an English browser), so in Finnish the field is text in the Finnish form 31.12.2026.
// Values in and out are ISO dates (YYYY-MM-DD).
import { isoDate } from "../engine/dates";
import { html, raw } from "./html";
import { getLang } from "./texts";

/** ISO date as typed in a Finnish field: 31.12.2026. */
function finnish(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** A date input holding `iso`; `attrs` are the input's own attributes (data-*, aria-label). */
export function dateField(iso: string, attrs: string): string {
  if (getLang() !== "fi") return html`<input type="date" value="${iso}" ${raw(attrs)} />`;
  return html`<input type="text" class="date-text" inputmode="numeric" placeholder="pp.kk.vvvv" value="${finnish(iso)}" ${raw(attrs)} />`;
}

/** The ISO date a field holds (31.12.2026, 31.12.26 is not accepted, 2026-12-31), or null. */
export function parseDateField(text: string): string | null {
  const s = text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const fi = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  return fi ? isoDate(Number(fi[3]), Number(fi[2]), Number(fi[1])) : null;
}
