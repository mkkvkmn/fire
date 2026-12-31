// The "flow page" data shared by Tulot, Menot and Osingot: a hierarchy of rows with their amount.
import type { LedgerRow } from "../engine/types";
import { matches, menot, osinkotulot, tulot, type Measure, type Model, type RowFilter } from "./measures";
import { shiftPeriod, type Period } from "./period";

export type FlowKind = "tulot" | "menot" | "osingot";

type Level = "category" | "subCategory" | "description";

interface FlowSpec {
  measure: Measure;
  base: RowFilter;
  levels: Level[];
}

export const FLOWS: Record<FlowKind, FlowSpec> = {
  tulot: { measure: tulot, base: { class: "tulot" }, levels: ["category", "subCategory", "description"] },
  menot: { measure: menot, base: { class: "menot" }, levels: ["category", "subCategory", "description"] },
  osingot: { measure: osinkotulot, base: { subCategory: "osinkotulot" }, levels: ["description"] },
};

export interface FlowNode {
  label: string;
  /** Filter for the rows behind this node (for click-through). */
  filter: RowFilter;
  /** Only the rows behind this node: a measure of the node reads these, not the whole ledger. */
  model: Model;
  amount: number;
  /** True when the node has no rows in the period. */
  inactive: boolean;
  /** True when the node has no rows in the comparison period (`back` months earlier) either. */
  inactiveLastYear: boolean;
  children: FlowNode[];
}

function groupKey(r: LedgerRow, level: Level): string {
  return level === "description" ? r.description : r[level].toLowerCase();
}

/** The nodes of all rows of `m`, whatever their month, so a node can show its change even with nothing in the period. */
function tree(m: Model, kind: FlowKind, p: Period, depth: number, filter: RowFilter, back: number): FlowNode[] {
  const spec = FLOWS[kind];
  const level = spec.levels[depth];
  if (!level) return [];
  const groups = new Map<string, LedgerRow[]>();
  for (const r of m.rows) {
    const k = groupKey(r, level);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(r);
  }
  const nodes: FlowNode[] = [];
  for (const [key, list] of groups) {
    const f: RowFilter = { ...filter, [level]: key };
    const model = m.only(list);
    // children are computed when first read: most nodes stay closed
    let kids: FlowNode[] | undefined;
    const children = (): FlowNode[] => {
      if (!kids) {
        const c = tree(model, kind, p, depth + 1, f, back);
        // A single unnamed child repeats its parent; leave it out.
        kids = c.length === 1 && c[0]!.label === "" ? c[0]!.children : c;
      }
      return kids;
    };
    nodes.push({
      label: key,
      filter: { ...spec.base, ...f },
      model,
      amount: spec.measure(model, p),
      inactive: model.rowsIn(p).length === 0,
      inactiveLastYear: model.rowsIn(shiftPeriod(p, -back)).length === 0,
      get children() {
        return children();
      },
    });
  }
  return nodes.sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label));
}

/** `back`: how many months earlier the comparison period lies (12 = the year before). */
export function flowTree(m: Model, kind: FlowKind, p: Period, back = 12): FlowNode[] {
  const spec = FLOWS[kind];
  const all = m.rows.filter((r) => matches(r, spec.base));
  return tree(m.only(all), kind, p, 0, {}, back);
}
