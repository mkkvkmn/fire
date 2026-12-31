// Tuonti › Tarkistukset: the checks of an import (new accounts, duplicates, fixes without a row,
// unreadable rows, rows in locked months), each a section that is green and closed when it is fine.
import type { Fix, LedgerRow, SourceRow } from "../../engine/types";
import type { Staging } from "../../project/staging";
import { accountsWithoutOwner, members } from "../../project/service";
import type { Project } from "../../storage/project";
import { classification } from "../../ui/classification";
import { formatCount, formatDate, formatMoney } from "../../ui/format";
import { html, option, raw } from "../../ui/html";
import { icon } from "../../ui/icons";
import { fmt, plural, t, type TextKey } from "../../ui/texts";

function task(
  id: string,
  ic: "lock" | "unlink" | "copy" | "fileX" | "user",
  title: string,
  n: number,
  body: string,
  okText: TextKey,
  /** The pill text when it is not "n to decide". */
  pill = plural(n, "toDecideOne", "toDecide"),
): string {
  if (n === 0) {
    return html`<details class="card task ok" id="${id}">
      <summary>
        ${raw(icon(ic))}<span class="title">${title}</span><span class="pill ok">${raw(icon("check"))}${t("checkOk")}</span>
      </summary>
      <p class="small muted">${t(okText)}</p>
    </details>`;
  }
  return html`<details class="card task" id="${id}" open>
    <summary>${raw(icon(ic))}<span class="title">${title}</span><span class="pill warn">${pill}</span></summary>
    ${raw(body)}
  </details>`;
}

/**
 * One source row as every check shows it: the cells of the preview table below the checks (date,
 * description, details, account, amount), then the file. A value that could not be read shows as the
 * file has it. `under` is put under the description (why a row cannot be read).
 */
function rowCells(
  project: Project,
  r: SourceRow,
  cols = profileFor(project, r.sourceFile)?.columns,
  under = "",
  /** A cell of the table's own, between the amount and the file (the classification). */
  extra = "",
): string {
  const date = r.fields.date !== null ? formatDate(r.fields.date) : (cols ? r.columns[cols.date] : "") || "∅";
  const amount = r.fields.amount !== null ? formatMoney(r.fields.amount) : (cols ? r.columns[cols.amount] : "") || "∅";
  return html`<td class="num c-date ${r.fields.date === null ? "bad-text" : ""}">${date}</td>
    <td>${r.fields.description}${raw(under)}</td>
    <td class="muted c-info">${r.fields.info}</td>
    <td class="c-account">${r.fields.account}</td>
    <td class="num ${r.fields.amount === null ? "bad-text" : ""}">${amount}</td>
    ${raw(extra)}
    <td class="small muted mono">${r.sourceFile}</td>`;
}

/**
 * The head over rowCells; `first` is a column before them (a tick box), `last` one after them (the
 * buttons), `extra` the head of the table's own cell.
 */
function rowHead(first: boolean, last: boolean, extra = ""): string {
  return html`<tr>
    ${raw(first ? html`<th></th>` : "")}
    <th>${t("colDate")}</th>
    <th>${t("colDescription")}</th>
    <th class="c-info">${t("colInfo")}</th>
    <th class="c-account">${t("colAccount")}</th>
    <th class="num">${t("colAmount")}</th>
    ${raw(extra)}
    <th>${t("colFile")}</th>
    ${raw(last ? html`<th></th>` : "")}
  </tr>`;
}

function profileFor(project: Project, fileName: string) {
  const p = project;
  const file = p.getSourceFiles().find((f) => f.name === fileName);
  return file ? p.getProfiles().find((x) => x.id === file.profileId) : undefined;
}

/** The rows of a check: what to decide on the left, its buttons on the right. `cls`: "rows" for source rows (rowCells). */
function checkTable(rows: string[], head = "", cls = ""): string {
  return html`<div class="table-wrap">
    <table class="check-table ${cls}">
      ${raw(
        head
          ? html`<thead>
              ${raw(head)}
            </thead>`
          : "",
      )}
      <tbody>
        ${raw(rows.join(""))}
      </tbody>
    </table>
  </div>`;
}

/** Accounts that are new in the staged files: whose money their rows are (default owner suggested). */
export function ownerSection(project: Project, staging: Staging): string {
  const st = staging;
  const accounts = accountsWithoutOwner(project, st.stagedRows());
  if (accounts.length === 0) return task("owners", "user", t("ownerTitle"), 0, "", "ownerOk");
  const ms = members(project);
  const def = project.getSettings().defaultOwner;
  const rows = accounts.map((a) => {
    const cur = st.accountOwners[a] || def;
    const opts = ms.map((m) => option(m, m, m === cur)).join("");
    return html`<tr>
      <td>
        <div class="small"><b>${a}</b></div>
      </td>
      <td class="num row-actions">
        <select data-owner-acc="${a}" aria-label="${fmt("ownerOf", { a })}">
          ${raw(opts)}
        </select>
      </td>
    </tr>`;
  });
  const body = html`<div class="note small">
      ${raw(icon("user"))}
      <div>${t("ownerBody")}</div>
    </div>
    ${raw(
      checkTable(
        rows,
        html`<tr>
          <th>${t("colAccount")}</th>
          <th>${t("acctOwner")}</th>
        </tr>`,
        "owner-table",
      ),
    )}`;
  return task("owners", "user", t("ownerTitle"), accounts.length, body, "ownerOk");
}

/** The column mapping of each staged file: it is not in the project yet, so its file profile is the one chosen in Tiedostot. */
function stagedCols(project: Project, staging: Staging) {
  const profiles = project.getProfiles();
  return new Map(staging.files.map((f) => [f.name, profiles.find((x) => x.id === f.profileId)?.columns]));
}

/**
 * `ledger` holds the rows these source rows give in the ledger: the table shows what each one is
 * categorised as, because that is what changes the locked month's figures.
 */
export function lateSection(project: Project, staging: Staging, staged: SourceRow[], stored: SourceRow[], ledger: LedgerRow[]): string {
  if (staged.length + stored.length === 0) return task("late", "lock", t("lateTitle"), 0, "", "lateOk");
  const skip = staging.skipLate;
  const byTx = new Map<string, LedgerRow[]>();
  for (const l of ledger) byTx.set(l.txId, [...(byTx.get(l.txId) ?? []), l]);
  const cls = (r: SourceRow) => {
    // one line per different classification: a split row can have several
    const seen = new Map<string, string>();
    for (const l of byTx.get(r.txId) ?? [])
      seen.set(`${l.class}|${l.category}|${l.subCategory}`, classification(l.class, l.category, l.subCategory));
    return html`<td>${raw(seen.size ? [...seen.values()].join("") : "-")}</td>`;
  };
  const row = (r: SourceRow, kind: "s" | "p") =>
    html`<tr>
      <td class="tick">
        <input
          type="checkbox"
          data-late="${kind}:${r.txId}"
          ${raw(kind === "s" && skip.has(r.txId) ? "" : "checked")}
          aria-label="${t("addThisRow")}"
        />
      </td>
      ${raw(rowCells(project, r, kind === "s" ? stagedCols(project, staging).get(r.sourceFile) : undefined, "", cls(r)))}
    </tr>`;
  const body = html`<div class="note small">
      ${raw(icon("lock"))}
      <div>${t("lateBody")}</div>
    </div>
    ${raw(checkTable([...staged.map((r) => row(r, "s")), ...stored.map((r) => row(r, "p"))], rowHead(true, false, html`<th>${t("colClassification")}</th>`), "rows"))}
    <div class="actions">
      <button type="button" class="primary" data-imp="lateAdd">${t("addSelected")}</button
      ><button type="button" class="ghost" data-imp="lateSkip">${t("leaveOut")}</button>
    </div>`;
  return task("late", "lock", t("lateTitle"), staged.length + stored.length, body, "lateOk");
}

export function orphanSection(fixes: Fix[]): string {
  if (fixes.length === 0) return task("orphans", "unlink", t("orphanTitle"), 0, "", "orphanOk");
  const rows = fixes.map((f) => {
    const what = [f.class, f.category, f.subCategory].filter(Boolean).join(" › ") || (f.parts ? t("splitFix") : "-");
    return html`<tr>
      <td>
        <div class="small">${fmt("orphanLine", { id: f.id, what })}</div>
        <div class="small muted mono">${f.txId}</div>
      </td>
      <td class="num row-actions">
        <a class="btn sm" href="#/settings/fixes">${t("retarget")}</a
        ><button type="button" class="sm ghost danger" data-imp="delFix" data-id="${f.id}">${t("remove")}</button>
      </td>
    </tr>`;
  });
  const body = html`<div class="note small">
      ${raw(icon("unlink"))}
      <div>${t("orphanBody")}</div>
    </div>
    ${raw(checkTable(rows))}`;
  return task("orphans", "unlink", t("orphanTitle"), fixes.length, body, "orphanOk");
}

export function dupSection(project: Project, groups: SourceRow[][]): string {
  if (groups.length === 0) return task("dups", "copy", t("dupTitle"), 0, "", "dupOk");
  // one table row per source row; the buttons of a group stand beside its rows
  const rows = groups.map((g, i) =>
    g
      .map(
        (r, k) =>
          html`<tr class="${k < g.length - 1 ? "group-open" : ""}">
            ${raw(rowCells(project, r))}
            ${raw(
              k === 0
                ? html`<td class="num row-actions" rowspan="${g.length}">
                    <button type="button" class="sm" data-imp="dupKeep" data-i="${i}">${t("dupKeepAll")}</button>
                    <button type="button" class="sm ghost" data-imp="dupDrop" data-i="${i}">${t("dupDropNewer")}</button>
                  </td>`
                : "",
            )}
          </tr>`,
      )
      .join(""),
  );
  const body = html`<div class="note small">
      ${raw(icon("copy"))}
      <div>${t("dupBody")}</div>
    </div>
    ${raw(checkTable(rows, rowHead(false, true), "rows"))}`;
  return task("dups", "copy", t("dupTitle"), groups.length, body, "dupOk");
}

/**
 * Rows whose date or amount does not read: those of the files being imported first (they can still
 * be corrected in the file), then the ones the project has (they can only be left out).
 */
export function invalidSection(project: Project, staging: Staging, stored: SourceRow[]): string {
  const staged = staging.unreadableRows();
  const rows = [...staged, ...stored];
  if (rows.length === 0) return task("invalid", "fileX", t("invalidTitle"), 0, "", "invalidOk");
  const isStaged = new Set(staged.map((r) => r.txId));
  const staged0 = stagedCols(project, staging);
  const colsOf = (r: SourceRow) => (isStaged.has(r.txId) ? staged0.get(r.sourceFile) : profileFor(project, r.sourceFile)?.columns);
  // the value that failed, as the file has it
  const why = (r: SourceRow) => {
    const cols = colsOf(r);
    const parts: string[] = [];
    if (r.fields.date === null) parts.push(fmt("invalidDate", { v: (cols ? r.columns[cols.date] : "") || "∅" }));
    if (r.fields.amount === null) parts.push(fmt("invalidAmount", { v: (cols ? r.columns[cols.amount] : "") || "∅" }));
    return parts.join(" · ");
  };
  const list = rows.slice(0, 20).map(
    (r) =>
      html`<tr>
        ${raw(
          rowCells(
            project,
            r,
            colsOf(r),
            html`<div class="small bad-text">${why(r)}</div>
              ${raw(isStaged.has(r.txId) ? html`<div class="small muted">${t("invalidStaged")}</div>` : "")}`,
          ),
        )}
        <td class="num row-actions">
          ${raw(
            isStaged.has(r.txId)
              ? ""
              : html`<button type="button" class="sm ghost" data-imp="dropInvalid" data-tx="${r.txId}">${t("leaveOut")}</button>`,
          )}
        </td>
      </tr>`,
  );
  const body = html`<div class="note small">
      ${raw(icon("fileX"))}
      <div>${t("invalidBody")}</div>
    </div>
    ${raw(checkTable(list, rowHead(false, true), "rows"))}
    ${raw(rows.length > list.length ? html`<p class="small muted">${fmt("showingNofM", { a: formatCount(list.length), n: formatCount(rows.length) })}</p>` : "")}`;
  // a row of a new file is corrected in the file; only a row the project has is decided here
  const pill = [
    stored.length ? plural(stored.length, "toDecideOne", "toDecide") : "",
    staged.length ? plural(staged.length, "toFixOne", "toFix") : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return task("invalid", "fileX", t("invalidTitle"), rows.length, body, "invalidOk", pill);
}
