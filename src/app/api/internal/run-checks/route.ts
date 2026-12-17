import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { monitors } from "@/db/schema";
import { runCheck } from "@/lib/check/runner";
import { recordCheck } from "@/lib/check/record";
import { DEFAULT_CONCURRENCY, mapWithConcurrency, selectDue } from "@/lib/check/schedule";
import { env } from "@/env";
import { inc } from "@/lib/metrics";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
/** A cycle over many slow monitors must not be cut off mid-run. */
export const maxDuration = 300;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

let running = false;

export async function POST(request: Request) {
  const secret = request.headers.get("x-runner-secret") ?? "";
  if (!safeEqual(secret, env.CHECK_RUNNER_SECRET)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (running) {
    // Visible on /api/metrics: a cycle that keeps being skipped means the
    // previous one is overrunning its interval, and checks are falling behind.
    inc("status_runner_skipped_total");
    return Response.json({ skipped: true, reason: "already running" });
  }

  running = true;
  try {
    const all = await db.select().from(monitors).where(eq(monitors.active, true));
    const due = selectDue(all, Date.now());

    let checked = 0;
    let failures = 0;

    // Bounded concurrency rather than one-at-a-time. Sequentially, fifty
    // monitors with a 10s timeout take over 500s — longer than the interval
    // between invocations, so every tick skipped and checks fell behind for
    // good. Results are recorded as they resolve, so a slow target does not
    // hold up the rest of the cycle.
    await mapWithConcurrency(due, DEFAULT_CONCURRENCY, async (monitor) => {
      const startedAt = new Date();
      const result = await runCheck(monitor.url, {
        timeoutMs: monitor.timeoutMs,
        expectedStatus: monitor.expectedStatus,
      });
      await recordCheck(monitor, result, { startedAt });
      checked += 1;
      if (!result.success) failures += 1;
    });

    inc("status_runs_total");
    logger.info({ checked, failures, due: due.length }, "run-checks completed");

    return Response.json({ checked, failures, due: due.length });
  } finally {
    running = false;
  }
}
