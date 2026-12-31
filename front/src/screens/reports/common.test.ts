// The period as the report pages write it.
import { describe, expect, it } from "vitest";
import { periodLabel } from "./common";

describe("a period in a table header", () => {
  it("writes its months as mm/yyyy", () => {
    expect(periodLabel({ from: "2024-01", to: "2024-12" })).toBe("01/2024 - 12/2024");
    expect(periodLabel({ from: "2024-03", to: "2024-03" })).toBe("03/2024");
  });
});
