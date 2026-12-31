// The second tab learns of the first one, and of its closing, through one Web Lock.
import { describe, expect, it } from "vitest";
import { watchOtherTab } from "./otherTab";

/** Web Locks for one name: a holder, and the requests that wait for it. */
function fakeLocks() {
  let held = false;
  const waiting: (() => void)[] = [];
  const grant = (cb: (lock: object | null) => unknown) => {
    held = true;
    void cb({});
  };
  return {
    locks: {
      request: (_name: string, a: unknown, b?: (lock: object | null) => unknown) => {
        const cb = (b ?? a) as (lock: object | null) => unknown;
        if (!held) grant(cb);
        else if (b) void cb(null);
        else waiting.push(() => grant(cb));
        return Promise.resolve();
      },
    } as unknown as LockManager,
    /** The tab that holds the lock closes. */
    closeHolder: () => {
      held = false;
      waiting.shift()?.();
    },
  };
}

describe("the app open in two tabs", () => {
  it("tells the second tab, and never the first", () => {
    const { locks } = fakeLocks();
    const first: boolean[] = [];
    const second: boolean[] = [];
    watchOtherTab((open) => first.push(open), locks);
    watchOtherTab((open) => second.push(open), locks);
    expect(first).toEqual([]);
    expect(second).toEqual([true]);
  });

  it("tells the second tab when the first one closes", () => {
    const { locks, closeHolder } = fakeLocks();
    const second: boolean[] = [];
    watchOtherTab(() => undefined, locks);
    watchOtherTab((open) => second.push(open), locks);
    closeHolder();
    expect(second).toEqual([true, false]);
  });

  it("leaves no unhandled rejection when the browser refuses a request", async () => {
    const refused = () => Promise.reject(new Error("SecurityError"));
    // the first request is refused
    watchOtherTab(() => undefined, { request: refused } as unknown as LockManager);
    // the second one is: another tab holds the lock, and waiting for it is refused
    const locks = {
      request: (_name: string, _a: unknown, b?: (lock: object | null) => unknown) => {
        if (b) void b(null);
        return refused();
      },
    } as unknown as LockManager;
    const calls: boolean[] = [];
    watchOtherTab((open) => calls.push(open), locks);
    // the test runner fails the run on a rejection that nothing handles by now
    await new Promise((done) => setTimeout(done));
    expect(calls).toEqual([true]);
  });

  it("does nothing in a browser without Web Locks", () => {
    const calls: boolean[] = [];
    watchOtherTab((open) => calls.push(open), null);
    expect(calls).toEqual([]);
  });
});
