// Tests the class tag: the label comes from the text catalog, so the English UI never prints the
// internal Finnish key as text (the key stays in the title for rule writers).
import { afterAll, describe, expect, it } from "vitest";
import { CLASSES, classification } from "./classification";
import { setLang } from "./texts";

afterAll(() => setLang("fi"));

describe("class tag", () => {
  it("names each class in English, with the internal key only in the title", () => {
    setLang("en");
    const names = ["Spending", "Income", "Assets", "Debts", "Excluded"];
    CLASSES.forEach((c, i) => {
      const tag = classification(c, "Food", "");
      expect(tag).toContain(`>${names[i]}</span>`);
      expect(tag).toContain(`title="${c}"`);
    });
  });

  it("names the classes in Finnish", () => {
    setLang("fi");
    expect(classification("velat", "Laina", "")).toContain(">Velat</span>");
    expect(classification("pois", "Siirto", "")).toContain(">Pois</span>");
  });
});
