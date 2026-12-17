/**
 * Admission control for the public status stream.
 *
 * `/api/status/<slug>/events` is unauthenticated and long-lived: every open
 * stream holds one Cloud Run in-flight request slot for as long as the tab is
 * open. The service runs `--max-instances 1` with Cloud Run's default
 * concurrency of 80 and no `--concurrency` override, so 80 idle status pages
 * consume the instance's entire request budget — and the scheduler's
 * `POST /api/internal/run-checks` is then queued behind them and times out.
 * Checks stop exactly when a status page has the most viewers, which is during
 * the incident it exists to report.
 *
 * This counter is per process, which is the right granularity here: with
 * `--max-instances 1` there is one process. If that changes, this becomes a
 * per-instance cap and the real limit is instances × cap.
 */

/**
 * Streams allowed at once, per process.
 *
 * Deliberately below Cloud Run's concurrency so the remaining slots are always
 * available to `/api/internal/run-checks`, `/api/healthz` and the monitor
 * pages. A status page needs a handful of viewers; a hundred is not a workload
 * this was designed for.
 */
export const MAX_STREAMS = Number(process.env.MAX_STATUS_STREAMS ?? 50);

/**
 * Streams one client (address) may hold at once.
 *
 * The cap above is global and the endpoint is unauthenticated, so a single
 * caller opening all 50 streams would refuse every other viewer. A browser tab
 * holds one or two streams (reconnect overlap); six leaves room for that while
 * making one address unable to take the whole budget.
 */
export const MAX_STREAMS_PER_CLIENT = Number(process.env.MAX_STATUS_STREAMS_PER_CLIENT ?? 6);

let open = 0;
const openByClient = new Map<string, number>();

export interface StreamSlot {
  release: () => void;
}

/**
 * Reserves a stream slot, or returns `null` when the limit is reached.
 *
 * `release` is idempotent, because both the abort signal and the stream's
 * `cancel()` call it and either may fire first.
 */
export function acquireStreamSlot(
  limit = MAX_STREAMS,
  client?: string,
  perClientLimit = MAX_STREAMS_PER_CLIENT,
): StreamSlot | null {
  if (open >= limit) return null;

  const held = client ? (openByClient.get(client) ?? 0) : 0;
  if (client && held >= perClientLimit) return null;

  open += 1;
  if (client) openByClient.set(client, held + 1);

  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      open -= 1;
      if (client) {
        const left = (openByClient.get(client) ?? 1) - 1;
        if (left > 0) openByClient.set(client, left);
        else openByClient.delete(client);
      }
    },
  };
}

/** Open streams right now. Test-only visibility. */
export function openStreams(): number {
  return open;
}
