// The settings draft and what it is checked against: tabs, list columns, the draft of every list,
// and the checks before saving. No DOM.
import { parseDate } from "../../engine/dates";
import { isMatchAll, isSlowPattern } from "../../engine/categorize";
import type { AmountMatch, Fix, Rule, Split, Target } from "../../engine/types";
import { lockedFixChanges, type SettingsDraft } from "../../project/service";
import type { Project } from "../../storage/project";
import { CLASSES as CLASS_KEYS, CLASS_LABEL } from "../../ui/classification";
import { parseNumber } from "../../ui/numberField";
import { fmt, t, type TextKey } from "../../ui/texts";

export { parseNumber };

export type Tab = "rules" | "categories" | "splits" | "fixes" | "targets" | "profiles" | "scripts";
export const TABS: [Tab, TextKey][] = [
  ["rules", "tabRules"],
  ["categories", "tabCategories"],
  ["fixes", "tabFixes"],
  ["targets", "tabTargets"],
  ["splits", "tabSplits"],
  ["profiles", "tabProfiles"],
  ["scripts", "tabScripts"],
];
/** The tabs that are a list of items with one editor (Tilit has its own: accountsView). */
export type ListTab = "rules" | "fixes" | "targets";

type Kind = "text" | "number" | "date" | "class" | "amountMatch";
export interface Col {
  key: string;
  label: TextKey;
  kind: Kind;
  /** Empty input removes the field (fixes: unset means "keep the value"). */
  optional?: boolean;
  /** The field gets a list of choices (see choices()). */
  list?: boolean;
}

export const CLASSES: [string, TextKey][] = CLASS_KEYS.map((c) => [c, CLASS_LABEL[c]!]);
export const AMOUNT_MATCH: [AmountMatch, TextKey][] = [
  ["any", "amountAnyShort"],
  ["pos", "amountPosShort"],
  ["neg", "amountNegShort"],
  ["zero", "amountZeroShort"],
];

export const COLS: Record<ListTab, Col[]> = {
  rules: [
    { key: "account", label: "colAccount", kind: "text" },
    { key: "description", label: "colDescription", kind: "text" },
    { key: "info", label: "colInfo", kind: "text" },
    { key: "amount", label: "fieldAmountMatch", kind: "amountMatch" },
    { key: "class", label: "fieldClass", kind: "class" },
    { key: "category", label: "fieldCategory", kind: "text", list: true },
    { key: "subCategory", label: "fieldSubCategory", kind: "text", list: true },
  ],
  fixes: [
    { key: "owner", label: "colOwner", kind: "text", optional: true, list: true },
    { key: "date", label: "colDate", kind: "date", optional: true },
    { key: "description", label: "colDescription", kind: "text", optional: true },
    { key: "info", label: "colInfo", kind: "text", optional: true },
    { key: "amount", label: "colAmount", kind: "number", optional: true },
    { key: "class", label: "fieldClass", kind: "class", optional: true },
    { key: "category", label: "fieldCategory", kind: "text", optional: true, list: true },
    { key: "subCategory", label: "fieldSubCategory", kind: "text", optional: true, list: true },
  ],
  targets: [
    { key: "name", label: "colName", kind: "text" },
    { key: "start", label: "colStart", kind: "date" },
    { key: "end", label: "colEnd", kind: "date" },
    { key: "owner", label: "colOwner", kind: "text", list: true },
    { key: "monthlyAmount", label: "colMonthly", kind: "number" },
    { key: "class", label: "fieldClass", kind: "class" },
    { key: "category", label: "fieldCategory", kind: "text", list: true },
    { key: "subCategory", label: "fieldSubCategory", kind: "text", list: true },
  ],
};

/** Rows a section of a rule's matches shows first, and how many more each "Näytä lisää" adds. */
export const HIT_ROWS = 10;
export const HIT_MORE = 50;
export const MAX_SEARCH = 20;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** False for a date that does not exist (2026-02-31). */
const exists = (iso: string) => parseDate(iso, "%Y-%m-%d") === iso;

export type Item = Record<string, unknown>;

export interface Draft {
  revision: number;
  rules: Rule[];
  splits: Split[];
  fixes: Fix[];
  targets: Target[];
  defaultOwner: string;
  /** Owner of each account's rows that no split covers. */
  accountOwners: Record<string, string>;
}

export function nextNumericId(ids: string[]): string {
  return String(ids.reduce((m, id) => (/^\d+$/.test(id) ? Math.max(m, Number(id)) : m), 0) + 1);
}

/**
 * Moves the rule at `from` to the start, to the end, or right after the rule with id `after`, in
 * place. Returns its new place, or -1 (nothing moved) when no rule has that id.
 */
export function moveRule(rules: Rule[], from: number, to: "start" | "end" | { after: string }): number {
  let at: number;
  if (to === "start") at = 0;
  else if (to === "end") at = rules.length - 1;
  else {
    const j = rules.findIndex((r) => r.id === to.after);
    if (j < 0) return -1;
    // after the rule: once this one is taken out, a rule above it moves up by one
    at = j < from ? j + 1 : j;
  }
  const [rule] = rules.splice(from, 1);
  rules.splice(at, 0, rule!);
  return at;
}

/** The settings a draft holds, as they are previewed, compared and saved. */
export function toSettings(d: Draft): SettingsDraft {
  return {
    rules: d.rules,
    splits: d.splits,
    fixes: d.fixes,
    targets: d.targets,
    defaultOwner: d.defaultOwner.trim(),
    accountOwners: d.accountOwners,
  };
}

/** A correction by its number and its row: a number freed by a removal is given again to another row. */
const fixKey = (f: Fix) => `${f.id}|${f.txId}`;

/** The stored corrections with what the user changed in `mine` since `base` was loaded: added, edited and removed ones. */
export function rebaseFixes(mine: Fix[], base: Fix[], stored: Fix[]): Fix[] {
  const was = new Map(base.map((f) => [fixKey(f), JSON.stringify(f)]));
  const has = new Set(mine.map(fixKey));
  const removed = new Set([...was.keys()].filter((k) => !has.has(k)));
  const out = stored.filter((f) => !removed.has(fixKey(f)));
  for (const f of mine) {
    if (was.get(fixKey(f)) === JSON.stringify(f)) continue;
    const at = out.findIndex((x) => x.id === f.id);
    if (at < 0) out.push(f);
    else if (was.has(fixKey(f)) && fixKey(out[at]!) === fixKey(f)) out[at] = f;
    // the number went to another correction meanwhile: both stay, this one with the next free number
    else out.push({ ...f, id: nextNumericId([...stored, ...mine, ...out].map((x) => x.id)) });
  }
  return out;
}

/** The stored account owners with what the user changed in `mine` since `base` was loaded, account by account. */
function rebaseOwners(mine: Draft["accountOwners"], base: Draft["accountOwners"], stored: Draft["accountOwners"]): Draft["accountOwners"] {
  const out = new Map(Object.entries(stored));
  for (const account of Object.keys(base)) if (!Object.hasOwn(mine, account)) out.delete(account);
  for (const [account, owner] of Object.entries(mine))
    if (!Object.hasOwn(base, account) || base[account] !== owner) out.set(account, owner);
  return Object.fromEntries(out);
}

/**
 * The draft moved on to newer stored settings: what the user did not change since `base` was loaded
 * is as stored now. Corrections (Tapahtumat changes them too) and account owners (an import adds
 * accounts) are compared one by one, the rest as whole lists.
 */
export function rebaseDraft(d: Draft, base: Draft, stored: Draft): Draft {
  const own = <K extends keyof Draft>(k: K): Draft[K] => (JSON.stringify(d[k]) === JSON.stringify(base[k]) ? stored[k] : d[k]);
  return {
    ...d,
    revision: stored.revision,
    rules: own("rules"),
    splits: own("splits"),
    fixes: rebaseFixes(d.fixes, base.fixes, stored.fixes),
    targets: own("targets"),
    defaultOwner: own("defaultOwner"),
    accountOwners: rebaseOwners(d.accountOwners, base.accountOwners, stored.accountOwners),
  };
}

/** New items left half-made in the draft, by list. */
export type Unfinished = Pick<Draft, ListTab>;

/**
 * Takes the new items (not in `base`, the stored settings) that the checks refuse out of a copy of
 * the draft, so they do not block a save made elsewhere in Asetukset. `open` is the item the save is
 * for: it is checked like before. `remove` is a deletion done on the copy.
 */
export function withoutUnfinished(
  p: Project,
  base: Draft,
  d: Draft,
  o: { open?: Partial<Record<ListTab, number>>; remove?: (d: Draft) => void } = {},
): { ready: Draft; left: Unfinished } {
  const ready = JSON.parse(JSON.stringify(d)) as Draft;
  const alone = { ...base, rules: [], splits: [], targets: [] };
  const isNew = <T extends { id: string }>(was: T[]) => {
    const ids = new Set(was.map((x) => x.id));
    return (x: T) => !ids.has(x.id);
  };
  const bad = new Set<unknown>([
    ...ready.rules.filter(isNew(base.rules)).filter((x) => validate(p, { ...alone, rules: [x] })),
    // a target has no id: the new ones are the last ones
    ...ready.targets.slice(base.targets.length).filter((x) => validate(p, { ...alone, targets: [x] })),
    // one refused only for a locked month is not half-made: withoutLockedFixChanges takes care of it
    ...ready.fixes.filter(isNew(base.fixes)).filter((x) => {
      const fixes = [...base.fixes, x];
      return lockedFixChanges(p, fixes).length === 0 && validate(p, { ...alone, fixes });
    }),
  ]);
  for (const [tab, i] of Object.entries(o.open ?? {})) bad.delete(ready[tab as ListTab][i]);
  o.remove?.(ready);
  const take = <T>(list: T[]) => list.filter((x) => bad.has(x));
  const left = { rules: take(ready.rules), fixes: take(ready.fixes), targets: take(ready.targets) };
  ready.rules = ready.rules.filter((x) => !bad.has(x));
  ready.fixes = ready.fixes.filter((x) => !bad.has(x));
  ready.targets = ready.targets.filter((x) => !bad.has(x));
  return { ready, left };
}

/** What a combo adds when the typed value is new. */
export const NOUN: Record<string, TextKey> = { category: "nounMain", subCategory: "nounSub", owner: "nounOwner" };

/**
 * What is wrong with an item's dates, or "". A date that does not exist is asked only of items new
 * or changed in this draft: a stored one would block every save, also the one that repairs another.
 */
function dateError<T>(item: T, dates: string[], stored: () => T[]): string {
  if (!dates.every((x) => ISO_DATE.test(x))) return t("badDate");
  const wrong = dates.find((x) => !exists(x));
  if (wrong === undefined || stored().some((x) => JSON.stringify(x) === JSON.stringify(item))) return "";
  return fmt("invalidDate", { v: wrong });
}

/** Checks the draft before preview; returns an error message or "". */
export function validate(p: Project, d: Draft): string {
  const saved = new Map(p.getRules().map((r) => [r.id, r]));
  // only text that is new: a stored rule keeps matching, and its other fields can be changed
  for (const r of d.rules)
    for (const k of ["account", "description", "info"] as const)
      if (r[k] !== saved.get(r.id)?.[k] && isSlowPattern(r[k])) return fmt("slowPattern", { e: r[k] });
  // a rule without a condition would match every row: a rule left empty by mistake (an amount
  // alone is a condition: v2's rule 0 takes every zero-sum row out). Asked only of rules new or
  // changed in this draft, so an old rule like that does not block every later save.
  const noCond = d.rules.find(
    (r) =>
      JSON.stringify(saved.get(r.id)) !== JSON.stringify(r) &&
      isMatchAll(r.account) &&
      isMatchAll(r.description) &&
      isMatchAll(r.info) &&
      (!r.amount || r.amount === "any"),
  );
  if (noCond) return fmt("ruleNoCondition", { id: noCond.id });
  const noClass = d.rules.find((r) => !r.class);
  if (noClass) return fmt("needClassRule", { id: noClass.id });
  for (const s of d.splits) {
    const wrong = dateError(s, [s.start, s.end], () => p.getSplits());
    if (wrong) return wrong;
    if (!Number.isFinite(s.share) || s.share < 0 || s.share > 1) return t("badShare");
    if (!s.owner.trim()) return t("needOwner");
  }
  for (const x of d.targets) {
    const wrong = dateError(x, [x.start, x.end], () => p.getTargets());
    if (wrong) return wrong;
    if (!Number.isFinite(x.monthlyAmount)) return t("badNumber");
    if (!x.name.trim()) return t("needName");
    if (!x.class) return fmt("needClassTarget", { name: x.name });
  }
  for (const f of d.fixes) {
    const wrong = f.date === undefined ? "" : dateError(f, [f.date], () => p.getFixes());
    if (wrong) return wrong;
    if (f.amount !== undefined && !Number.isFinite(f.amount)) return t("badNumber");
  }
  if (!d.defaultOwner.trim()) return t("needOwner");
  const locked = lockedFixChanges(p, d.fixes);
  if (locked.length > 0) return fmt("fixLocked", { ids: locked.join(", "), m: p.getSettings().lockedThrough });
  return "";
}
