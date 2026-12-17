import { describe, expect, it } from "vitest";
import { mapWithConcurrency, selectDue, type ScheduledMonitor } from "./schedule";

const T = 1_800_000_000_000;

function monitor(overrides: Partial<ScheduledMonitor>): ScheduledMonitor & { name: string } {
  return {
    id: "m",
    name: "m",
    lastCheckedAt: null,
    intervalSec: 60,
    ...overrides,
  };
}

describe("selectDue", () => {
  it("includes a monitor that has never been checked", () => {
    expect(selectDue([monitor({ lastCheckedAt: null })], T)).toHaveLength(1);
  });

  it("measures the interval from the last check, not the last start", () => {
    const fresh = monitor({ id: "fresh", lastCheckedAt: new Date(T - 30_000) });
    const stale = monitor({ id: "stale", lastCheckedAt: new Date(T - 60_000) });
    const due = selectDue([fresh, stale], T);

    expect(due.map((m) => m.id)).toEqual(["stale"]);
  });

  it("honours a per-monitor interval", () => {
    const fast = monitor({ id: "fast", intervalSec: 30, lastCheckedAt: new Date(T - 40_000) });
    const slow = monitor({ id: "slow", intervalSec: 3600, lastCheckedAt: new Date(T - 40_000) });
    expect(selectDue([fast, slow], T).map((m) => m.id)).toEqual(["fast"]);
  });

  it("does not mutate its input", () => {
    const input = [monitor({ lastCheckedAt: null })];
    selectDue(input, T);
    expect(input).toHaveLength(1);
  });
});

describe("mapWithConcurrency", () => {
  it("returns results in input order regardless of completion order", async () => {
    const delays = [30, 5, 20, 1];
    const results = await mapWithConcurrency(delays, 4, async (ms) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return ms;
    });
    expect(results).toEqual(delays);
  });

  it("never exceeds the concurrency limit", async () => {
    let inFlight = 0;
    let peak = 0;

    await mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i), 3, async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return null;
    });

    expect(peak).toBe(3);
  });

  it("handles an empty list and a limit above the item count", async () => {
    expect(await mapWithConcurrency([], 5, async () => 1)).toEqual([]);
    expect(await mapWithConcurrency([1, 2], 50, async (n) => n * 2)).toEqual([2, 4]);
  });

  it("rejects when a worker throws", async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
  });
});

describe("mapWithConcurrency", () => {
  it("waits for every worker to settle before rejecting", async () => {
    // `Promise.all` rejected on the first failure while other workers were still
    // running, and the caller's `finally` cleared its single-flight flag — so the
    // next cycle could start while this one's leftovers were in flight.
    let slowFinished = false;

    await expect(
      mapWithConcurrency([1, 2, 3], 3, async (item) => {
        if (item === 1) throw new Error("boom");
        await new Promise((resolve) => setTimeout(resolve, 40));
        slowFinished = true;
        return item;
      }),
    ).rejects.toThrow("boom");

    expect(slowFinished).toBe(true);
  });

  it("keeps results in input order", async () => {
    const results = await mapWithConcurrency([3, 1, 2], 2, async (n) => n * 10);
    expect(results).toEqual([30, 10, 20]);
  });
});
