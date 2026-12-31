// The working copy that loads is the one saved last, also when the private file storage refuses a write.
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWorkingCopy, saveWorkingCopy } from "./workingCopy";

const stored = new Map<string, unknown>();
vi.mock("./idb", () => ({
  idbSet: async (k: string, v: unknown) => void stored.set(k, v),
  idbGet: async (k: string) => stored.get(k),
  idbDelete: async (k: string) => void stored.delete(k),
}));
afterEach(() => vi.unstubAllGlobals());

const meta = (fileName: string) => ({ fileName, dirty: true, updatedAt: "2026-01-01" });

describe("working copy", () => {
  it("does not bring back an older private file after a write that failed", async () => {
    const files = new Map<string, Blob>();
    let full = false;
    const dir = {
      getFileHandle: async (name: string, o?: { create: boolean }) => {
        if (!o?.create && !files.has(name)) throw new Error("not found");
        const write = async (data: BlobPart) => {
          if (full) throw new Error("disk full");
          files.set(name, new Blob([data]));
        };
        return { getFile: async () => files.get(name), createWritable: async () => ({ write, close: async () => undefined }) };
      },
      removeEntry: async (name: string) => void files.delete(name),
    };
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => dir } });
    await saveWorkingCopy(new Uint8Array([1]), meta("old"));
    full = true;
    await saveWorkingCopy(new Uint8Array([2]), meta("new"));
    const copy = await loadWorkingCopy();
    expect([...copy!.bytes]).toEqual([2]);
    expect(copy!.meta.fileName).toBe("new");
  });
});
