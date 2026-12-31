// The move from v2 does not start without a member.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../app/session";
import { MigrateView } from "./migrateView";

afterEach(() => vi.unstubAllGlobals());

describe("the move from v2", () => {
  it("starts only when the default member is given, and else asks for it", async () => {
    const field = { value: " ", reportValidity: vi.fn() };
    vi.stubGlobal("document", { querySelector: () => field });
    const session = { state: { error: "" }, migrate: vi.fn(async () => null) };
    const view = new MigrateView(
      session as unknown as Session,
      () => undefined,
      () => undefined,
    );
    // files were picked
    (view as unknown as { found: object }).found = {};
    const run = () => view.onClick({ dataset: { mig: "run" } } as unknown as HTMLButtonElement);
    await run();
    expect(session.migrate).not.toHaveBeenCalled();
    expect(field.reportValidity).toHaveBeenCalledOnce();
    view.onChange({ dataset: { mig: "defaultOwner" }, value: "Ada" } as unknown as HTMLInputElement);
    await run();
    expect(session.migrate).toHaveBeenCalledOnce();
  });
});
