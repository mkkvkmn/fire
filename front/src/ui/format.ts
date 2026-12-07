// Number, money and date formatting by UI language, all through Intl: fi writes −1 234,56 €, 12,3 %
// and 16.1.2024; en writes −€1,234.56, 12.3% and 16/01/2024.
import { locale } from "./texts";

/** U+2212. Intl writes it in Finnish but a hyphen in English; one glyph keeps signed columns even in both. */
const MINUS = "−";

export interface NumberOptions {
  /** Decimals: fixed, or at most this many with `trim`. */
  digits?: number;
  /** A change: "+" before a rise and "−" before a fall; a change that rounds to zero has no sign. */
  change?: boolean;
  /** Drop trailing zeros (chart axes, a share like 33.3 % or 50 %). */
  trim?: boolean;
  /** False drops the thousands separator (formatInput). */
  grouping?: boolean;
}

function format(v: number, style: Intl.NumberFormatOptions, digits: number, o: NumberOptions): string {
  // a value that rounds to zero is plain zero: −0.4 is "0 €", not "−0 €"
  const scale = style.style === "percent" ? 10 ** (digits + 2) : 10 ** digits;
  const x = Math.round(Math.abs(v) * scale) === 0 ? 0 : v;
  return new Intl.NumberFormat(locale(), {
    ...style,
    minimumFractionDigits: o.trim ? 0 : digits,
    maximumFractionDigits: digits,
    signDisplay: o.change ? "exceptZero" : "auto",
    useGrouping: o.grouping ?? true,
  })
    .format(x)
    .replace(/-/g, MINUS);
}

/**
 * An amount in euros, the one money format of the app. Reports show whole euros (`digits: 0`); a single
 * row (ledger, import, settings) shows cents, the default.
 */
export function formatMoney(v: number, o: NumberOptions = {}): string {
  // NaN (a failed sum) shows as zero, not as "€NaN"
  if (!Number.isFinite(v)) v = 0;
  const digits = o.digits ?? 2;
  // whole euros round half up as the reports always did (Math.round); a change rounds its size, so
  // +2.5 and −2.5 both show 3
  const x = digits === 0 && !o.change ? Math.round(v) : v;
  return format(x, { style: "currency", currency: "EUR" }, digits, o);
}

/** A ratio as a percentage: 0.123 is "12%" (en) or "12 %" (fi); `digits` decimals, default none. */
export function formatPercent(v: number, o: NumberOptions = {}): string {
  return format(v, { style: "percent" }, o.digits ?? 0, o);
}

/** A plain number (years, percentage points, an input value); `digits` decimals, default none. */
export function formatNumber(v: number, o: NumberOptions = {}): string {
  return format(v, {}, o.digits ?? 0, o);
}

/**
 * A number put back into an input field: no thousands separator and no trailing zeros, so
 * parseNumber (ui/numberField.ts) reads it back to the same value in both languages.
 */
export function formatInput(v: number, digits: number): string {
  return formatNumber(v, { digits, trim: true, grouping: false });
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat(locale()).format(n);
}

/** ISO `YYYY-MM-DD` to a local date without time zone shifts. */
export function formatDate(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Intl.DateTimeFormat(locale(), { timeZone: "UTC", day: "numeric", month: "numeric", year: "numeric" }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}
