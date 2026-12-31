// fire reads every amount as euros. A file can say otherwise in a currency column: these rows are
// counted, so the import can say that their amounts are summed as euros.
import type { SourceProfile, SourceRow } from "./types";

/** The exact header of a currency column (not "Currency Amount"). */
const CURRENCY_HEADER = /^(valuutta|currency)$/i;
const EURO = new Set(["", "EUR", "€"]);

export interface ForeignCurrency {
  currency: string;
  rows: number;
}

/**
 * The rows whose currency column names another currency than the euro, counted per currency, most
 * rows first. Nothing for a file read by a preprocessor: its columns are fire's own, and the Nordnet
 * report's "currency" is the currency of the price, while its market value is in euros.
 */
export function foreignCurrencies(rows: readonly SourceRow[], profile: SourceProfile): ForeignCurrency[] {
  if (profile.preprocessor || rows.length === 0) return [];
  const header = Object.keys(rows[0]!.columns).find((h) => CURRENCY_HEADER.test(h.trim()));
  if (header === undefined) return [];
  const counts = new Map<string, number>();
  for (const r of rows) {
    const currency = (r.columns[header] ?? "").trim().toUpperCase();
    if (!EURO.has(currency)) counts.set(currency, (counts.get(currency) ?? 0) + 1);
  }
  return [...counts]
    .map(([currency, n]) => ({ currency, rows: n }))
    .sort((a, b) => b.rows - a.rows || a.currency.localeCompare(b.currency));
}
