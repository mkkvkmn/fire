// Tarkistukset says when it shows only the first of the unreadable rows.
import { beforeAll, describe, expect, it } from "vitest";
import type { SqlJsStatic } from "sql.js";
import type { SourceRow } from "../../engine/types";
import type { Staging } from "../../project/staging";
import { Project } from "../../storage/project";
import { loadSqlJs } from "../../storage/sqljs";
import { fmt } from "../../ui/texts";
import { invalidSection } from "./checks";

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await loadSqlJs();
});

const row = (i: number): SourceRow => ({
  txId: `x-${i}`,
  contentHash: "x",
  occurrence: i,
  sourceFile: "bank.csv",
  columns: {},
  fields: { account: "bank", date: null, description: `Row ${i}`, info: "", amount: -5 },
});

describe("unreadable rows", () => {
  const staging = { files: [], unreadableRows: () => [] } as unknown as Staging;
  const shown = (n: number) =>
    invalidSection(
      Project.create(SQL),
      staging,
      Array.from({ length: n }, (_, i) => row(i)),
    );

  it("say how many there are when not all of them show", () => {
    expect(shown(21)).toContain(fmt("showingNofM", { a: 20, n: 21 }));
    expect(shown(20)).not.toContain(fmt("showingNofM", { a: 20, n: 20 }));
  });
});
