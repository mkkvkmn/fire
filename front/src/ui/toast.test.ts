// Tests the toast timer: it waits while paused (hover or focus) and then uses the time it had left.
import { afterEach, describe, expect, it, vi } from "vitest";
import { pausableTimeout } from "./toast";

afterEach(() => vi.useRealTimers());

describe("pausableTimeout", () => {
  it("fires after its time when nothing pauses it", () => {
    vi.useFakeTimers();
    const done = vi.fn();
    pausableTimeout(8000, done);
    vi.advanceTimersByTime(7999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledOnce();
  });

  it("does not fire while paused, and resumes with the time left", () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const timer = pausableTimeout(8000, done);
    vi.advanceTimersByTime(5000);
    timer.pause();
    vi.advanceTimersByTime(60_000);
    expect(done).not.toHaveBeenCalled();
    timer.resume();
    vi.advanceTimersByTime(2999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledOnce();
  });
});
