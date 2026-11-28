// Tests that a stacked table keeps its table roles: header cells, rows and cells, for screen readers.
import { describe, expect, it } from "vitest";
import { keepTableRoles, STACKED_TABLES } from "./tableRoles";

/** A small stand-in for a DOM element: a tag, its parent and its attributes. */
class Part {
  attrs: Record<string, string> = {};
  constructor(
    readonly tagName: string,
    readonly parent: Part | null,
    readonly kids: Part[] = [],
  ) {}
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  closest(sel: string): Part | null {
    return this.tagName.toLowerCase() === sel ? this : (this.parent?.closest(sel) ?? null);
  }
  all(): Part[] {
    return this.kids.flatMap((k) => [k, ...k.all()]);
  }
  querySelectorAll(): Part[] {
    return this.all();
  }
}

function table(): { root: { querySelectorAll: (sel: string) => Part[] }; parts: Part[]; table: Part } {
  const t = new Part("TABLE", null);
  const thead = new Part("THEAD", t);
  const tbody = new Part("TBODY", t);
  t.kids.push(thead, tbody);
  const hr = new Part("TR", thead);
  thead.kids.push(hr);
  hr.kids.push(new Part("TH", hr));
  const br = new Part("TR", tbody);
  tbody.kids.push(br);
  br.kids.push(new Part("TD", br));
  return { root: { querySelectorAll: (sel: string) => (sel === STACKED_TABLES ? [t] : []) }, parts: t.all(), table: t };
}

describe("keepTableRoles", () => {
  it("gives the table, its row groups, rows, header cells and cells their roles", () => {
    const { root, parts, table: t } = table();
    keepTableRoles(root as unknown as ParentNode);
    expect(t.attrs.role).toBe("table");
    expect(parts.map((p) => `${p.tagName}:${p.attrs.role}`)).toEqual([
      "THEAD:rowgroup",
      "TR:row",
      "TH:columnheader",
      "TBODY:rowgroup",
      "TR:row",
      "TD:cell",
    ]);
  });
});
