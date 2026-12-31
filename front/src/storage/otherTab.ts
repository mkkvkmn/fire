// Two tabs of the app share one working copy and write over each other's changes. The tab that
// came second learns of the first through a Web Lock that the first tab holds until it closes.

const LOCK = "fire-working-copy";

/** A lock is held until its callback's promise settles: this one never does, so the tab holds it until it closes. */
const untilClosed = () => new Promise<void>(() => undefined);

/**
 * Calls `onChange(true)` when another tab of this address has the app open, and `onChange(false)`
 * when that tab closes. Never called in the tab that came first, nor in a browser without Web Locks.
 */
export function watchOtherTab(onChange: (open: boolean) => void, locks: LockManager | null = navigator.locks ?? null): void {
  if (!locks) return;
  void locks
    .request(LOCK, { ifAvailable: true }, (lock) => {
      if (lock) return untilClosed();
      onChange(true);
      // granted when the tabs before this one have closed: this tab is the first one now
      void locks
        .request(LOCK, () => {
          onChange(false);
          return untilClosed();
        })
        // refused (site data blocked): the banner stays, and an unhandled rejection would show the crash message
        .catch(() => undefined);
      return undefined;
    })
    // refused (site data blocked): no banner, and an unhandled rejection would show the crash message
    .catch(() => undefined);
}
