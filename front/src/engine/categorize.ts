// Categorisation (port of s_04_categorizer.py): rules apply in order, case-insensitive regex search
// on account, description and info, an amount sign check, and the last matching rule wins.
import type { AmountMatch, Rule, SourceRow } from "./types";

export interface Categorizable {
  account: string;
  description: string;
  info: string;
  /** null: the amount could not be read, and no rule matches. */
  amount: number | null;
}

interface Category {
  ruleId: string;
  class: string;
  category: string;
  subCategory: string;
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One character of a pattern: a plain or escaped one, or a class ([a-z]). */
const ATOM = String.raw`(?:\\.|\[(?:\\.|[^\]\\])*\]|[^\\()[\]|?*+{}])`;
const SLOW_PATTERN = new RegExp(
  String.raw`(?<!\\)\((?:\?:)?(?:(?:\\.|[^\\()])*\|)?(?:${ATOM}[?*])*${ATOM}(?:[+*]|\{\d+,\d*\})\??(?:${ATOM}[?*])*(?:\|(?:\\.|[^\\()])*)?\)(?:[+*]|\{\d+,\}|\{(?:\d+,)?\d\d+\})`,
);

/**
 * True for a repeated group that is itself one repeated character, with only optional ones beside
 * it: (a+)+, (\w+\s?)*, (\d+|x)+. A long text can be divided between the two repeats in so many ways
 * that one test can block the page for minutes. Other slow patterns exist; this is the form that
 * people write. Asked when a rule or a file name pattern is saved: a stored one still matches.
 */
export function isSlowPattern(pattern: string): boolean {
  return SLOW_PATTERN.test(pattern);
}

/** The amount match that fits every row: "neg" or "pos" when they all share that sign, else "any" (a purchase and its refund). */
export function amountMatchOf(amounts: readonly (number | null)[]): AmountMatch {
  const known = amounts.filter((a): a is number => a !== null);
  if (known.length > 0 && known.every((a) => a < 0)) return "neg";
  if (known.length > 0 && known.every((a) => a > 0)) return "pos";
  return "any";
}

/**
 * A rule draft that matches a row: its account, description and info as literal text, and the sign
 * of its amount (or `amountMatch`, when the draft stands for several rows).
 */
export function ruleFromRow(row: Categorizable & { amountMatch?: AmountMatch }, id: string): Rule {
  const amount = row.amount ?? 0;
  return {
    id,
    account: escapeRegex(row.account.trim()),
    description: escapeRegex(row.description.trim()),
    info: escapeRegex(row.info.trim()),
    amount: row.amountMatch ?? (amount > 0 ? "pos" : amount < 0 ? "neg" : "zero"),
    class: "",
    category: "",
    subCategory: "",
  };
}

/** Empty, "*" and ".*" all mean "match everything", as validate_categories does. */
export function isMatchAll(pattern: string): boolean {
  const p = pattern.trim();
  return p === "" || p === "*" || p === ".*";
}

export function normalizeAmountMatch(value: string): AmountMatch {
  const v = value.trim().toLowerCase();
  return v === "pos" || v === "neg" || v === "zero" ? v : "any";
}

/** One field's condition of a rule: true when the text fits it. */
interface RulePattern {
  test(text: string): boolean;
}

export interface CompiledRule {
  rule: Rule;
  account: RulePattern | null;
  description: RulePattern | null;
  info: RulePattern | null;
}

/** Text as its words: lower case, with every run of punctuation and spaces as one space. */
function words(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * A row's text in lower case and as its words. Every rule asks for the same three texts of a row
 * (account, description, info), one rule after another, so the last few texts are kept: with
 * many rules, working them out again each time is most of the time of a categorisation.
 */
interface TextForms {
  text: string;
  /** The text with each letter as one character: a file made on a Mac writes "ä" as "a" and a mark. */
  nfc: string;
  lower: string;
  words: string;
  /** Has a letter outside the Latin alphabets, where a pattern and lower case can fold case differently. */
  exotic: boolean;
}
const recent: (TextForms | undefined)[] = [undefined, undefined, undefined, undefined];
let oldest = 0;
function formsOf(text: string): TextForms {
  for (const f of recent) if (f !== undefined && f.text === text) return f;
  const nfc = text.normalize("NFC");
  const f = { text, nfc, lower: nfc.toLowerCase(), words: words(nfc), exotic: /[\u0250-\uffff]/.test(nfc) };
  recent[oldest] = f;
  oldest = (oldest + 1) % recent.length;
  return f;
}

/**
 * A rule's text matches in two ways, in any letter case. As plain text: the row's text has the same
 * words in the same order, whatever the punctuation, so "ETF EUR Dist" and "ETF EUR (Dist)" find
 * each other. And as a pattern (a regular expression, as in v2). Text that is not a valid pattern
 * ("EUR (Dist") is plain text only. Text with an anchor, a class or a repeat ("^ale", "\d+") is no
 * words: without those signs it would match what the pattern leaves out ("Kalevala", "Lidl").
 */
function compilePattern(rule: Rule, field: "account" | "description" | "info"): RulePattern | null {
  // both sides as one form: the rule may be typed on one system and the file made on another
  const p = rule[field].normalize("NFC");
  if (isMatchAll(p)) return null;
  const plain = p.toLowerCase();
  // "" for a pattern's signs, and for text with no letter or digit: no word match
  const asWords = /[\\^$*+?|[\]{}]/.test(p) ? "" : words(p);
  let pattern: RegExp | null = null;
  try {
    pattern = new RegExp(p, "i");
  } catch {
    // not a pattern: plain text
  }
  // Most rules are plain words ("K Market", "Netflix"). For them the word match finds everything the
  // pattern would, in one search of a text that is kept, so the pattern is not run: with many
  // rules and rows that makes a categorisation several times faster.
  if (pattern !== null && asWords !== "" && asWords === plain) {
    const literal = pattern;
    return {
      test: (text) => {
        const row = formsOf(text);
        return row.words.includes(asWords) || (row.exotic && literal.test(row.nfc));
      },
    };
  }
  return {
    test: (text) => {
      const row = formsOf(text);
      if (pattern !== null && pattern.test(row.nfc)) return true;
      return row.lower.includes(plain) || (asWords !== "" && row.words.includes(asWords));
    },
  };
}

export function compileRules(rules: Rule[]): CompiledRule[] {
  return rules.map((rule) => ({
    rule,
    account: compilePattern(rule, "account"),
    description: compilePattern(rule, "description"),
    info: compilePattern(rule, "info"),
  }));
}

function amountMatches(match: AmountMatch, amount: number): boolean {
  if (match === "pos") return amount > 0;
  if (match === "neg") return amount < 0;
  if (match === "zero") return amount === 0;
  return true;
}

export function ruleMatches(c: CompiledRule, row: Categorizable): boolean {
  return (
    row.amount !== null &&
    (c.account === null || c.account.test(row.account)) &&
    (c.description === null || c.description.test(row.description)) &&
    (c.info === null || c.info.test(row.info)) &&
    amountMatches(c.rule.amount, row.amount)
  );
}

/** Category of one row from the last matching rule, or null when no rule matches. */
export function categorizeRow(compiled: CompiledRule[], row: Categorizable): Category | null {
  for (let i = compiled.length - 1; i >= 0; i--) {
    const c = compiled[i]!;
    if (ruleMatches(c, row)) {
      return { ruleId: c.rule.id, class: c.rule.class, category: c.rule.category, subCategory: c.rule.subCategory };
    }
  }
  return null;
}

/**
 * Per rule id, the transactions that rule decides (the last match wins). Rows without an amount
 * are not categorised, so no rule decides them. By transaction, not by a ledger row's ruleId:
 * a fix puts its own id there.
 */
export function decidedTransactions(compiled: CompiledRule[], rows: readonly SourceRow[]): Map<string, Set<string>> {
  const byRule = new Map<string, Set<string>>();
  for (const r of rows) {
    const cat = categorizeRow(compiled, r.fields);
    if (!cat) continue;
    let set = byRule.get(cat.ruleId);
    if (!set) byRule.set(cat.ruleId, (set = new Set()));
    set.add(r.txId);
  }
  return byRule;
}
