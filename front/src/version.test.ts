// Guards the version label: the deployed site shows its tag, and nothing but a plain version gets into the page.
import { describe, expect, it } from "vitest";
import { versionLabel } from "../vite.config.ts";

const tagRun = (name: string) => ({ GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: name });

describe("version label", () => {
  it("shows the tag of a tag run, without the v", () => {
    expect(versionLabel(tagRun("v4.5.6"), "1.0.0")).toBe("4.5.6");
    expect(versionLabel(tagRun("v4.5.6-rc.1"), "1.0.0")).toBe("4.5.6-rc.1");
  });

  it("falls back without a tag run", () => {
    expect(versionLabel({}, "1.0.0")).toBe("1.0.0");
    expect(versionLabel({ GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "v4.5.6" }, "1.0.0")).toBe("1.0.0");
  });

  it("falls back when the tag is not a plain version", () => {
    for (const name of ["4.5.6", "vv4.5.6", "v4..6", "v4.5.6-", "v4.5.6-<b>", "v4.5.6 x", "vnext"]) {
      expect(versionLabel(tagRun(name), "1.0.0"), name).toBe("1.0.0");
    }
  });
});
