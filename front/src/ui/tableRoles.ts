// Stacked phone rows (style.css, the 600 px blocks) give table parts display block or grid, and
// Safari then drops the table semantics: explicit roles keep rows, cells and headers for screen readers.

/** The tables that turn into stacked rows on a phone: Transactions, Files and the Settings lists. */
export const STACKED_TABLES = "table.rows-table, table.files, table.row-list";

const ROLE: Record<string, string> = { THEAD: "rowgroup", TBODY: "rowgroup", TFOOT: "rowgroup", TR: "row", TD: "cell" };

/** Gives every stacked table under root its table roles; run after a render, and after a line is redrawn. */
export function keepTableRoles(root: ParentNode): void {
  for (const table of root.querySelectorAll(STACKED_TABLES)) {
    table.setAttribute("role", "table");
    for (const el of table.querySelectorAll("thead, tbody, tfoot, tr, th, td")) {
      el.setAttribute("role", el.tagName === "TH" ? (el.closest("thead") ? "columnheader" : "rowheader") : ROLE[el.tagName]!);
    }
  }
}
