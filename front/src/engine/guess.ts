// Guesses a profile for an unknown file from its table: date column and format, amount column and
// decimal separator, description and info columns. The file profile editor starts from the guess.
import { parseAmount } from "./amounts";
import { escapeRegex } from "./categorize";
import { parseDate } from "./dates";
import type { SourceProfile, Table } from "./types";

export const DATE_FORMATS = [
  "%d.%m.%Y",
  "%Y-%m-%d",
  "%Y/%m/%d",
  "%d/%m/%Y",
  "%m/%d/%Y",
  "%d.%m.%y",
  "%d.%m.%Y %H:%M",
  "%d.%m.%Y %H:%M:%S",
  "%Y-%m-%d %H:%M:%S.%f|%Y-%m-%d %H:%M:%S",
  "%Y-%m-%dT%H:%M:%S",
];

// Header words in order of preference.
const DATE_HEADER = ["kirjauspäivä", "kirjaus", "päivämäärä", "päivä", "paiva", "pvm", "date", "booking"];
const AMOUNT_HEADER = ["summa", "amount", "määrä", "maara", "eur", "sum", "arvo", "value"];
const DESCRIPTION_HEADER = [
  "saajan nimi",
  "saaja",
  "otsikko",
  "description",
  "selite",
  "text",
  "nimi",
  "kuvaus",
  "payee",
  "merchant",
  "arvopaperi",
  "stock",
];
const INFO_HEADER = ["viesti", "info", "tapahtumalaji", "tapahtumatyyppi", "tyyppi", "message", "category", "kategoria"];

function values(table: Table, col: number, limit = 200): string[] {
  return table.rows
    .slice(0, limit)
    .map((r) => r[col] ?? "")
    .filter((v) => v.trim() !== "");
}

function share(vals: string[], ok: (v: string) => boolean): number {
  return vals.length === 0 ? 0 : vals.filter(ok).length / vals.length;
}

/** The first format that parses at least 90 % of the values, or null. */
export function guessDateFormat(vals: string[]): string | null {
  return DATE_FORMATS.find((f) => share(vals, (v) => parseDate(v, f) !== null) >= 0.9) ?? null;
}

/**
 * The first value of a date column whose day-month and month-day readings differ, when every value
 * that either reads is read by both (no day is over 12); null otherwise. A value neither reads (a
 * "Total" footer) says nothing. Only for a format whose twin with day and month swapped is a
 * format banks use ("%d/%m/%Y" and "%m/%d/%Y"): a dotted date is never month first.
 */
export function readsBothWays(vals: readonly string[], format: string): string | null {
  const twin = format.replace(/%([dm])/g, (_, k: string) => (k === "d" ? "%m" : "%d"));
  if (twin === format || !DATE_FORMATS.includes(twin)) return null;
  const dates = vals.map((v) => ({ v, a: parseDate(v, format), b: parseDate(v, twin) })).filter((d) => d.a !== null || d.b !== null);
  if (dates.some((d) => d.a === null || d.b === null)) return null;
  return dates.find((d) => d.a !== d.b)?.v ?? null;
}

export function guessDecimal(vals: string[]): "," | "." {
  const comma = vals.filter((v) => /\d,\d{1,2}$/.test(v.trim())).length;
  const dot = vals.filter((v) => /\d\.\d{1,2}$/.test(v.trim())).length;
  return dot > comma ? "." : ",";
}

type NumberFormat = Pick<SourceProfile, "decimalSeparator" | "thousandsSeparator">;

/**
 * The numbers of the values, without spaces and signs; none when one of them cannot be written in the
 * format. `strict`: only as a program groups them (1.234, not 1234 or 007), to prove a new separator.
 */
function numbersIn(vals: string[], f: NumberFormat, strict: boolean): string[] {
  const groups = `(\\${f.thousandsSeparator}\\d{3})*`;
  const whole = strict ? `0|[1-9]\\d{0,2}${groups}` : `\\d*|\\d+${groups}`;
  const form = new RegExp(`^(${whole})(\\${f.decimalSeparator}\\d+)?$`);
  const numbers = vals.map((v) => v.replace(/[\s+\-\u2212\u2013]/g, "")).filter((v) => /^[\d.,']+$/.test(v));
  return numbers.every((v) => form.test(v)) ? numbers : [];
}

/** True when the values show that they group thousands: 1.234,56 with "." as the thousands separator. */
function groupsThousands(vals: string[], f: NumberFormat): boolean {
  const numbers = numbersIn(vals, f, true);
  const separated = numbers.filter((v) => v.includes(f.thousandsSeparator));
  if (separated.length === 0) return false;
  return (
    // 1.234,56 or 1.234.567, or 1.234 beside 5,00
    separated.some((v) => v.includes(f.decimalSeparator) || v.split(f.thousandsSeparator).length > 2) ||
    numbers.some((v) => /[.,]\d{1,2}$/.test(v)) ||
    // 2.000 beside 500: with three decimals the other would be 500.000, and with no closing zeros the first would be 2
    (separated.some((v) => v.endsWith("0")) && numbers.some((v) => !/[.,]/.test(v)))
  );
}

/**
 * The number format of a column. A new thousands separator is there only when the values prove it:
 * 1.234 alone can also be a number with three decimals. A format already chosen (`now`) stays when it
 * has a thousands separator and every value can be written that way.
 */
function guessNumbers(vals: string[], now?: NumberFormat): NumberFormat {
  if (now?.thousandsSeparator && now.thousandsSeparator !== now.decimalSeparator && numbersIn(vals, now, false).length)
    return { decimalSeparator: now.decimalSeparator, thousandsSeparator: now.thousandsSeparator };
  const grouped = (
    [
      { decimalSeparator: ",", thousandsSeparator: "." },
      { decimalSeparator: ".", thousandsSeparator: "," },
    ] as const
  ).find((f) => groupsThousands(vals, f));
  return grouped ?? { decimalSeparator: guessDecimal(vals), thousandsSeparator: "" };
}

/** The number format of the amounts in these columns (see guessNumbers); `now` when the columns hold nothing to judge by. */
export function guessAmounts(table: Table, columns: string[], now: NumberFormat, keep = true): NumberFormat {
  const vals = columns.flatMap((c) => values(table, table.headers.indexOf(c), Infinity));
  return vals.length ? guessNumbers(vals, keep ? now : undefined) : now;
}

function pick(headers: string[], words: string[], usable: (i: number) => boolean, exclude: number[] = []): number {
  const ok = (i: number) => !exclude.includes(i) && usable(i);
  const norm = headers.map((h) => h.trim().toLowerCase());
  // An exact header beats one that only contains the word ("Amount" over "Currency Amount");
  // earlier words beat later ones ("Summa" over "Määrä").
  for (const w of words) {
    const i = norm.findIndex((h, idx) => h === w && ok(idx));
    if (i >= 0) return i;
  }
  for (const w of words) {
    const i = norm.findIndex((h, idx) => h.includes(w) && ok(idx));
    if (i >= 0) return i;
  }
  return headers.findIndex((_, i) => ok(i));
}

interface ProfileGuess {
  columns: SourceProfile["columns"];
  dateFormats: string;
  decimalSeparator: "," | ".";
  thousandsSeparator: string;
}

/** Guesses a profile from the file's columns and values; `now` is the number format in use (see guessNumbers). */
export function guessProfile(table: Table, now?: NumberFormat): ProfileGuess {
  const { headers } = table;
  const dateFmt = headers.map((_, i) => guessDateFormat(values(table, i)));
  const dateCol = pick(headers, DATE_HEADER, (i) => dateFmt[i] !== null);
  const amountUsable = (i: number) => {
    const v = values(table, i);
    const format = guessNumbers(v, now);
    return v.length > 0 && share(v, (x) => parseAmount(x, format) !== null) >= 0.9;
  };
  const amountCol = pick(headers, AMOUNT_HEADER, (i) => i !== dateCol && amountUsable(i), [dateCol]);
  const textUsable = (i: number) => values(table, i).length > 0 && !amountUsable(i) && dateFmt[i] === null;
  const descCol = pick(headers, DESCRIPTION_HEADER, textUsable, [dateCol, amountCol]);
  const infoCol = pick(headers, INFO_HEADER, (i) => textUsable(i) && INFO_HEADER.some((w) => headers[i]!.toLowerCase().includes(w)), [
    dateCol,
    amountCol,
    descCol,
  ]);
  return {
    columns: {
      date: headers[dateCol] ?? "",
      amount: headers[amountCol] ?? "",
      description: descCol >= 0 ? [headers[descCol]!] : [],
      info: infoCol >= 0 ? [headers[infoCol]!] : [],
    },
    dateFormats: dateFmt[dateCol] ?? "%d.%m.%Y",
    // every row: one value far down can show the thousands separator, or that there is none
    ...guessNumbers(values(table, amountCol, Infinity), now),
  };
}

/** A file name pattern from a file name: the part before digits, dates and the extension. */
export function patternFromFileName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, "");
  const head = stem.split(/[_\- ]?\d/)[0] ?? stem;
  const base = head.length >= 3 ? head : stem;
  return escapeRegex(base);
}
