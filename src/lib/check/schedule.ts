/**
 * Which monitors are due, and how to run them without a stampede.
 *
 * Both pieces are pure so they can be tested without a database or a network:
 * the point of the check runner is scheduling, and scheduling rules buried in a
 * route handler are rules nobody can verify.
 */

export type ScheduledMonitor = {
  id: string;
  lastCheckedAt: Date | null;
  intervalSec: number;
};

/**
 * A monitor is due when it has never been checked, or when its interval has
 * elapsed since the last check.
 *
 * `lastCheckedAt` is written after the check completes, so the interval is
 * measured from the end of one check to the start of the next. That is the
 * conservative reading: a slow check does not immediately look overdue.
 */
export function selectDue<T extends ScheduledMonitor>(
  monitors: readonly T[],
  now: number,
): T[] {
  return monitors.filter((monitor) => {
    if (!monitor.lastCheckedAt) return true;
    return now - monitor.lastCheckedAt.getTime() >= monitor.intervalSec * 1000;
  });
}

/**
 * How many monitors may be in flight at once.
 *
 * Sequential checking was the original shape, and it has a failure mode that is
 * easy to miss: fifty monitors with a 10s timeout take over 500 seconds, so the
 * next scheduled invocation finds the previous one still running and skips —
 * every minute, forever. Checks then fall further behind the longer they are
 * needed. A bounded pool keeps a cycle inside its interval without opening a
 * socket per monitor.
 */
export const DEFAULT_CONCURRENCY = 8;

/**
 * Runs `worker` over `items` with at most `limit` in flight.
 *
 * Results come back in input order; a rejection fails the whole run, because the
 * caller records each result as it resolves and a silent skip would leave a
 * monitor looking healthy for a cycle it was never checked.
 *
 * The rejection is raised only after *every* worker has settled. `Promise.all`
 * rejects on the first failure while the other workers are still running, and
 * the caller's `finally` then cleared its single-flight flag — so the next
 * invocation could start a second cycle overlapping the first one's leftovers.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (limit < 1) throw new RangeError("limit must be at least 1");

  const results = new Array<R>(items.length);
  let next = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  });

  const settled = await Promise.allSettled(runners);
  const failed = settled.find((outcome) => outcome.status === "rejected");
  if (failed && failed.status === "rejected") throw failed.reason;
  return results;
}
