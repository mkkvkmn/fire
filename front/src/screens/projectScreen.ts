// Projekti: the open project file (save as, download, close), key numbers, members, source files,
// the lock and recalculating locked months.
import { ask, askText } from "../ui/dialog";
import { slugName, type Session } from "../app/session";
import { isEmptyDiff, type LedgerDiff } from "../engine/diff";
import { addMonths, monthsBetween } from "../analytics/period";
import { previousMonth } from "../engine/lock";
import { makeDefaultMember, members, previewRecalc, recalcOpen, renameMember, setLock } from "../project/service";
import { canSaveInPlace, projectFileName } from "../storage/projectFile";
import { renderReview } from "../ui/diffView";
import { formatCount, formatDate } from "../ui/format";
import { html, raw } from "../ui/html";
import { icon } from "../ui/icons";
import { footer } from "../ui/shell";
import { fmt, getLang, locale, plural, t } from "../ui/texts";

/** A month in words, in full: "Joulukuu 2026". */
function monthName(month: string): string {
  const name = new Intl.DateTimeFormat(locale(), { month: "long" }).format(
    new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1),
  );
  return `${name.replace(/^./, (c) => c.toUpperCase())} ${month.slice(0, 4)}`;
}

/** Finnish writes a month name in lower case inside a sentence. */
const lower = (name: string) => (getLang() === "fi" ? name.toLowerCase() : name);

/** Months a..b in words: "Syyskuu \u2013 joulukuu 2026", "Joulukuu 2024 \u2013 marraskuu 2026", or one month alone. */
function monthSpan(a: string, b: string): string {
  if (a === b) return monthName(a);
  const start = a.slice(0, 4) === b.slice(0, 4) ? (monthName(a).split(" ")[0] ?? "") : monthName(a);
  return `${start} \u2013 ${lower(monthName(b))}`;
}

/** Files listed before "Näytä kaikki", newest first (as on Tuonti › Tiedostot). */
const RECENT_FILES = 10;

export class ProjectScreen {
  private showInfo = false;
  private allFiles = false;
  /** The one part of the lock card that is open: which months to open, how far to lock, or the review. */
  private lockPanel:
    | { kind: "open"; choice: "last" | "from" | "all"; from: string }
    | { kind: "lock"; through: string }
    | { kind: "recalc"; revision: number; diff: LedgerDiff }
    | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly session: Session,
    /** Number of added files that are not imported yet (they are lost when the project closes). */
    private readonly stagedFiles: () => number = () => 0,
    /** Unsaved Settings edits: a warning for the close dialog, and a way back to them when the user cancels. */
    private readonly settingsEdits: { unsavedNote(): string | undefined; showEdits(): void } = {
      unsavedNote: () => undefined,
      showEdits: () => {},
    },
  ) {
    root.addEventListener("click", (e) => this.onClick(e));
    root.addEventListener("change", (e) => this.onChange(e));
  }

  /** First and last month with actual rows (this month when there are none). Target rows run into the future, so they do not count. */
  private monthRange(): [string, string] {
    const p = this.session.state.project;
    const months = p
      ? p
          .getLedger()
          .filter((r) => r.rowType === "Actual")
          .map((r) => r.month)
          .filter(Boolean)
          .sort()
      : [];
    const now = previousMonth(new Date());
    return [months[0] ?? now, months.at(-1) ?? now];
  }

  render(): void {
    const s = this.session.state;
    const p = s.project;
    if (!p) {
      this.root.innerHTML = "";
      return;
    }
    const locked = p.getSettings().lockedThrough;
    this.root.innerHTML = html` <div class="page-head">
        <div><h1>${t("navProject")}</h1></div>
      </div>
      <div class="grid g-hero">${raw(this.fileCard())}${raw(this.stats())}</div>
      <div class="project-tools">${raw(this.lockCard(locked))}</div>
      <div class="section-label">${t("membersTitle")}</div>
      ${raw(this.membersCard())}
      <div class="section-label">${t("sourceFilesTitle")}</div>
      ${raw(this.filesCard())}
      <div class="phone-foot">${raw(footer())}</div>`;
  }

  /** The project's file name, or the name Save will suggest for a project never saved. */
  private fileName(): string {
    const s = this.session.state;
    return s.fileName || projectFileName(slugName(s.project!.getSettings().projectName) || "fire");
  }

  /** Where the project file is, worded for what this browser can do. */
  private where(): string {
    const s = this.session.state;
    const file = this.fileName();
    if (s.linked) return fmt("whereLinked", { file });
    if (!s.fileName) return fmt(canSaveInPlace() ? "whereNeverPick" : "whereNeverDownload", { file });
    if (!canSaveInPlace()) return fmt("whereDownload", { browser: browserName() || t("thisBrowser"), file });
    return fmt("whereUnlinked", { file });
  }

  /** What closing does to the file, plus a warning about unsaved changes. */
  private closeText(): string {
    const s = this.session.state;
    const file = this.fileName();
    const base = !s.fileName
      ? t("closeWhereNever")
      : s.linked || canSaveInPlace()
        ? fmt("closeWhereLinked", { file })
        : fmt("closeWhereDownload", { file });
    return s.dirty && s.fileName ? `${base} ${t("closeLosesChanges")}` : base;
  }

  private fileCard(): string {
    const s = this.session.state;
    const p = s.project!;
    const name = s.fileName || p.getSettings().projectName || t("unsavedProject");
    const note = s.sample ? t("projectSampleNote") : canSaveInPlace() ? t("projectWorkingCopy") : t("projectWorkingCopyDownload");
    const state = s.sample ? t("sampleNoSave") : s.dirty ? t("stateDirty") : s.fileName ? t("stateSaved") : t("stateNeverSaved");
    const buttons = s.sample
      ? html`<button type="button" class="ghost danger" data-a="close">${t("closeProject")}</button>`
      : html`${raw(canSaveInPlace() ? html`<button type="button" data-a="saveAs">${t("saveAs")}</button>` : "")}
          <button type="button" class="ghost" data-a="download">${raw(icon("download"))}${t("downloadCopy")}</button>
          <button type="button" class="ghost danger" data-a="close">${t("closeProject")}</button>`;
    const info = s.sample
      ? ""
      : html`<button
          type="button"
          class="sm ghost icon-only info-btn"
          data-a="info"
          aria-expanded="${String(this.showInfo)}"
          title="${t("whereInfo")}"
          aria-label="${t("whereInfo")}"
        >
          ${raw(icon("info"))}
        </button>`;
    const panel =
      this.showInfo && !s.sample
        ? html`<div class="file-info">
            <b>${t("whereInfo")}</b>
            <p>${this.where()}</p>
            <p class="muted">${t("wherePath")}</p>
            <p class="muted">${t("whereWorkingCopy")}</p>
          </div>`
        : "";
    return html`<section class="card">
      <div class="file-head">
        <div class="brand-mark big">${raw(icon("project"))}</div>
        <div class="grow">
          <h2 class="h3">${name}</h2>
          <span class="small"><span class="dot ${s.dirty ? "warn" : "ok"}"></span>${state}</span>
        </div>
        ${raw(info)}
      </div>
      ${raw(panel)}
      <p class="small muted">${note}</p>
      <div class="actions">${raw(buttons)}</div>
      ${raw(s.sample ? "" : html`<p class="small muted close-note">${this.closeText()}</p>`)}
    </section>`;
  }

  private stats(): string {
    const c = this.session.state.project!.counts();
    const tile = (label: string, v: number) =>
      html`<div class="tile">
        <div class="t">${label}</div>
        <div class="v">${formatCount(v)}</div>
      </div>`;
    return html`<section class="card">
      <div class="grid g-2 stat-grid">
        ${raw(tile(t("statFiles"), c.sourceFiles))}${raw(tile(t("statRawRows"), c.rawRows))}
        ${raw(tile(t("statLedger"), c.ledgerRows))}${raw(tile(t("statRules"), c.rules))}
      </div>
    </section>`;
  }

  private membersCard(): string {
    const p = this.session.state.project!;
    const def = p.getSettings().defaultOwner;
    const ledger = p.getLedger();
    const splits = p.getSplits();
    const targets = p.getTargets();
    const fixes = p.getFixes();
    const accountOwners = p.getSettings().accountOwners;
    const rows = members(p)
      .map((m) => {
        const nS = splits.filter((x) => x.owner === m).length;
        const nT = targets.filter((x) => x.owner === m).length;
        const nF = fixes.filter((f) => f.owner === m || f.parts?.some((x) => x.owner === m)).length;
        const nA = Object.values(accountOwners).filter((o) => o === m).length;
        const used = [
          nA ? fmt("memberUseAccounts", { n: nA }) : "",
          nS ? fmt("memberUseSplits", { n: nS }) : "",
          nT ? fmt("memberUseTargets", { n: nT }) : "",
          nF ? fmt("memberUseFixes", { n: nF }) : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const nRows = ledger.filter((r) => r.owner === m).length;
        const isDef = m === def;
        const inUse = nA + nS + nT + nF > 0;
        const remove = isDef
          ? html`<button type="button" class="sm ghost" disabled title="${t("memberRemoveDefault")}">${t("memberRemove")}</button>`
          : html`<button
              type="button"
              class="sm ghost danger"
              data-a="removeMember"
              data-m="${m}"
              ${raw(inUse ? html`disabled title="${t("memberRemoveUsed")}"` : "")}
            >
              ${t("memberRemove")}
            </button>`;
        return html`<tr>
          <td><input value="${m}" data-member="${m}" aria-label="${t("memberNameAria")}" /></td>
          <td>
            ${raw(isDef ? html`<span class="pill accent">${t("memberDefault")}</span>` : html`<button type="button" class="sm ghost" data-a="makeDefault" data-m="${m}">${t("memberMakeDefault")}</button>`)}
          </td>
          <td class="num">${formatCount(nRows)}</td>
          <td class="small muted">${used}</td>
          <td class="num">${raw(remove)}</td>
        </tr>`;
      })
      .join("");
    return html`<section class="card flush">
      <div class="table-wrap">
        <table class="members">
          <thead>
            <tr>
              <th>${t("memberName")}</th>
              <th>${t("memberRole")}</th>
              <th class="num">${t("memberRows")}</th>
              <th>${t("memberUsed")}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${raw(rows)}
          </tbody>
        </table>
      </div>
      <div class="actions card-foot">
        <button type="button" class="sm primary" data-a="addMember">${raw(icon("plus"))}${t("memberAdd")}</button
        ><span class="small muted">${t("membersBody")}</span>
      </div>
    </section>`;
  }

  private filesCard(): string {
    const p = this.session.state.project!;
    const files = p.getSourceFiles();
    if (files.length === 0) {
      return html`<section class="card">
        <p class="muted">${t("noFilesYet")} <a href="#/import/files">${t("importFilesLink")}</a></p>
      </section>`;
    }
    const profiles = new Map(p.getProfiles().map((x) => [x.id, x.name]));
    const date = new Intl.DateTimeFormat(locale(), { dateStyle: "short" });
    const shown = [...files].reverse().slice(0, this.allFiles ? undefined : RECENT_FILES);
    const rows = shown
      .map(
        (f) =>
          html`<tr>
            <td><span class="mono">${f.name}</span></td>
            <td>${profiles.get(f.profileId) ?? f.profileId}</td>
            <td class="num">${formatCount(f.rowCount)}</td>
            <td>${date.format(new Date(f.importedAt))}</td>
          </tr>`,
      )
      .join("");
    return html`<section class="card flush">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>${t("colFile")}</th>
              <th>${t("colProfile")}</th>
              <th class="num">${t("colRows")}</th>
              <th>${t("colImported")}</th>
            </tr>
          </thead>
          <tbody>
            ${raw(rows)}
          </tbody>
        </table>
      </div>
      ${raw(
        files.length > RECENT_FILES
          ? html`<div class="actions card-foot">
              <span class="grow"></span>
              <button type="button" class="sm" data-a="allFiles">
                ${this.allFiles ? t("filesShowRecent") : fmt("filesShowAll", { n: files.length })}
              </button>
            </div>`
          : "",
      )}
    </section>`;
  }

  /**
   * The lock as two rows, the open months and the locked ones, each with its own actions. Moving
   * the lock changes no row. The rows of open months that differ from the current settings change
   * only in "Laske uudelleen", after the review it shows.
   */
  private lockCard(locked: string): string {
    const p = this.session.state.project;
    if (!p) return "";
    const [first, last] = this.monthRange();
    const prev = previousMonth(new Date());
    const now = addMonths(prev, 1);
    const openFrom = locked ? addMonths(locked, 1) : first;
    const openTo = last > now ? last : now;
    // only a month that has ended can be locked: an unfinished one still gets rows
    const lockable = monthsBetween(openFrom, prev).reverse();
    const lockedFrom = locked && first > locked ? locked : first;
    const lockedMonths = locked ? monthsBetween(lockedFrom, locked).reverse() : [];
    const panel = this.lockPanel?.kind === "recalc" && this.lockPanel.revision !== this.session.state.revision ? null : this.lockPanel;
    const notes = [
      openFrom <= now ? fmt("lockFromDate", { m: monthName(now).split(" ")[0] ?? "", d: formatDate(`${addMonths(now, 1)}-01`) }) : "",
    ].filter(Boolean);
    const button = (a: string, text: string, on: boolean) =>
      html`<button type="button" class="${on ? "on" : ""}" aria-expanded="${on ? "true" : "false"}" data-a="${a}">${text}</button>`;
    const options = (months: string[], picked: string) =>
      months.map((m) => html`<option value="${m}" ${m === picked ? "selected" : ""}>${monthName(m)}</option>`).join("");

    let openPanel = "";
    if (panel?.kind === "open") {
      const radio = (choice: string, body: string) =>
        html`<label class="lock-choice">
          <input type="radio" name="lockOpen" data-lock-choice="${choice}" ${panel.choice === choice ? "checked" : ""} />${raw(body)}
        </label>`;
      openPanel = html`<div class="confirm-box">
        <h3>${t("lockOpenWhich")}</h3>
        ${raw(radio("last", html`<span>${fmt("lockOpenLast", { m: lower(monthName(locked)) })}</span>`))}
        ${raw(
          lockedMonths.length > 1
            ? radio(
                "from",
                html`<span>${t("lockOpenFrom")}</span>
                  <select data-lock-from aria-label="${t("lockOpenFrom")}">
                    ${raw(options(lockedMonths.slice(1), panel.from))}
                  </select>`,
              ) + radio("all", html`<span>${fmt("lockOpenAllMonths", { n: lockedMonths.length })}</span>`)
            : "",
        )}
        <div class="actions">
          <span class="small muted grow">${t("lockOpenNoChange")}</span>
          <button type="button" class="ghost" data-a="lockCancel">${t("cancel")}</button>
          <button type="button" class="primary" data-a="openConfirm">${t("lockOpenDo")}</button>
        </div>
      </div>`;
    }
    let lockPanel = "";
    if (panel?.kind === "lock") {
      lockPanel = html`<div class="confirm-box">
        <h3>${t("lockThroughWhich")}</h3>
        <label class="lock-choice">
          <span>${t("lockLastMonth")}</span>
          <select data-lock-through aria-label="${t("lockLastMonth")}">
            ${raw(options(lockable, panel.through))}
          </select>
        </label>
        <div class="actions">
          <span class="small muted grow">${t("lockKeeps")}</span>
          <button type="button" class="ghost" data-a="lockCancel">${t("cancel")}</button>
          <button type="button" class="primary" data-a="lockConfirm">${t("lockDo")}</button>
        </div>
      </div>`;
    }
    if (panel?.kind === "recalc") {
      lockPanel = isEmptyDiff(panel.diff)
        ? html`<div class="confirm-box">
            <p class="ok-text">${t("recalcSame")}</p>
            <div class="actions"><button type="button" class="ghost" data-a="lockCancel">${t("close")}</button></div>
          </div>`
        : html`<div class="confirm-box">
            ${raw(renderReview(panel.diff))}
            <div class="actions">
              <span class="small muted grow">${t("recalcNothingYet")}</span>
              <button type="button" class="ghost" data-a="lockCancel">${t("recalcReject")}</button>
              <button type="button" class="primary" data-a="recalcConfirm">${t("recalcAccept")}</button>
            </div>
          </div>`;
    }
    return html`<section class="card lock-card">
      <div class="card-head"><h2 class="h3">${t("lockTitle")}</h2></div>
      <div class="lock-state">
        ${raw(icon("unlock"))}
        <div>
          <span class="small lock-open-label">${t("lockStateOpen")}</span>
          <b>${openFrom <= openTo ? monthSpan(openFrom, openTo) : fmt("lockOpenFromOn", { m: monthName(openFrom) })}</b>
          ${raw(notes.map((n) => html`<span class="small muted">${n}</span>`).join(""))}
        </div>
        <div class="actions">
          ${raw(button("recalc", t("recalcButton"), panel?.kind === "recalc"))}
          ${raw(lockable.length ? button("lockChoose", t("lockDo"), panel?.kind === "lock") : "")}
        </div>
      </div>
      ${raw(lockPanel)}
      <div class="lock-state">
        ${raw(icon("lock"))}
        <div>
          <span class="small muted">${t("lockStateLocked")}</span>
          <b>${locked ? monthSpan(lockedFrom, locked) : t("lockNone")}</b>
        </div>
        <div class="actions">${raw(locked ? button("openChoose", t("lockOpenButton"), panel?.kind === "open") : "")}</div>
      </div>
      ${raw(openPanel)}
    </section>`;
  }

  private onChange(e: Event): void {
    const el = e.target as HTMLInputElement;
    // the choices of the lock card: kept as the user sets them, with no new render
    const panel = this.lockPanel;
    if (panel?.kind === "open" && el.dataset.lockChoice) panel.choice = el.dataset.lockChoice as typeof panel.choice;
    if (panel?.kind === "open" && el.dataset.lockFrom !== undefined) {
      panel.from = el.value;
      panel.choice = "from";
      const radio = this.root.querySelector<HTMLInputElement>('[data-lock-choice="from"]');
      if (radio) radio.checked = true;
    }
    if (panel?.kind === "lock" && el.dataset.lockThrough !== undefined) panel.through = el.value;
    const from = el.dataset.member;
    if (from === undefined) return;
    const to = el.value.trim();
    if (!to || to === from) {
      el.value = from;
      return;
    }
    if (members(this.session.state.project!).includes(to)) {
      el.value = from;
      return;
    }
    this.session.change((p) => renameMember(p, from, to));
  }

  private onClick(e: Event): void {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-a]");
    if (!btn || btn.disabled) return;
    const s = this.session;
    const edits = this.settingsEdits.unsavedNote();
    const guard = () => {
      const staged = this.stagedFiles();
      return ask(`${t("closeAsk")} ${this.closeText()}`, {
        ok: t("closeProject"),
        danger: s.state.dirty || !s.state.fileName || staged > 0 || edits !== undefined,
        note:
          [staged > 0 ? plural(staged, "closeLosesStagedOne", "closeLosesStagedMany") : "", edits ?? ""].filter(Boolean).join(" ") ||
          undefined,
      });
    };
    switch (btn.dataset.a) {
      case "allFiles":
        this.allFiles = !this.allFiles;
        this.render();
        break;
      case "info":
        this.showInfo = !this.showInfo;
        this.render();
        break;
      case "saveAs":
        void s.saveAs();
        break;
      case "download":
        s.download();
        break;
      case "close":
        void (
          s.state.sample ? ask(t("confirmLeaveSample"), { ok: t("closeProject"), danger: edits !== undefined, note: edits }) : guard()
        ).then(async (yes) => {
          if (!yes) return this.settingsEdits.showEdits();
          await s.close();
          location.hash = "#/";
        });
        break;
      case "makeDefault": {
        const m = btn.dataset.m ?? "";
        s.change((p) => makeDefaultMember(p, m));
        break;
      }
      case "addMember": {
        void askText(t("memberAddPrompt")).then((name) => {
          const p = s.state.project;
          if (!name || !p || members(p).includes(name)) return;
          s.change((proj) => proj.setSettings({ members: [...proj.getSettings().members, name] }));
        });
        break;
      }
      case "removeMember": {
        const m = btn.dataset.m ?? "";
        s.change((p) => p.setSettings({ members: p.getSettings().members.filter((x) => x !== m) }));
        break;
      }
      case "openChoose": {
        const locked = s.state.project?.getSettings().lockedThrough ?? "";
        if (!locked) return;
        this.lockPanel = this.lockPanel?.kind === "open" ? null : { kind: "open", choice: "last", from: addMonths(locked, -1) };
        this.render();
        break;
      }
      case "openConfirm": {
        const panel = this.lockPanel;
        const p = s.state.project;
        if (panel?.kind !== "open" || !p) return;
        const locked = p.getSettings().lockedThrough;
        const [first] = this.monthRange();
        // the lock moves to the month before the first one that opens; nothing stays locked before the first row
        const to = panel.choice === "all" ? "" : addMonths(panel.choice === "from" ? panel.from : locked, -1);
        this.lockPanel = null;
        s.change((proj) => setLock(proj, to < first ? "" : to));
        break;
      }
      case "lockChoose": {
        const p = s.state.project;
        if (!p) return;
        const locked = p.getSettings().lockedThrough;
        const through = previousMonth(new Date());
        if (locked && through <= locked) return;
        this.lockPanel = this.lockPanel?.kind === "lock" ? null : { kind: "lock", through };
        this.render();
        break;
      }
      case "lockConfirm": {
        const panel = this.lockPanel;
        if (panel?.kind !== "lock") return;
        this.lockPanel = null;
        s.change((p) => setLock(p, panel.through));
        break;
      }
      case "recalc": {
        const p = s.state.project;
        if (!p) return;
        this.lockPanel = this.lockPanel?.kind === "recalc" ? null : { kind: "recalc", revision: s.state.revision, diff: previewRecalc(p) };
        this.render();
        break;
      }
      case "recalcConfirm": {
        if (this.lockPanel?.kind !== "recalc" || this.lockPanel.revision !== s.state.revision) return;
        this.lockPanel = null;
        s.change((p) => recalcOpen(p));
        break;
      }
      case "lockCancel":
        this.lockPanel = null;
        this.render();
        break;
    }
  }
}

/** The browser's name, for wording only; what it can do is detected from its features. */
function browserName(): string {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return "Edge";
  if (/Firefox\//.test(ua)) return "Firefox";
  if (/Chrome\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "";
}
