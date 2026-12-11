import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { checks, incidents, monitors } from "@/db/schema";
import { nextTransition } from "./transition";
import { publish } from "@/lib/sse";
import { inc } from "@/lib/metrics";
import { logger } from "@/lib/logger";
import type { CheckResult } from "./runner";

/**
 * Persist a check result and drive incident open/close transitions, then
 * publish the new status to any connected status-page subscribers.
 */
export async function recordCheck(
  monitor: { id: string; slug: string; url: string },
  result: CheckResult,
): Promise<void> {
  // The check row, the monitor's `lastCheckedAt` and the incident it opens or
  // closes are one unit of work, so they are one transaction.
  //
  // They were five independent statements, and the incident state is *derived*
  // from the check history — the transition is recomputed from the previous row
  // on the next run and never re-derived for a past one. So a partial write did
  // not just lose a row, it desynchronised the two permanently:
  //
  //   check inserted, incident insert failed  -> that outage is consumed; every
  //     later failure computes `false -> false = none`, so the outage never gets
  //     an incident at all. The page shows "Down" with no disruption banner and
  //     nothing in the history.
  //   check inserted, resolve failed          -> the monitor is up but the
  //     incident stays "Ongoing" until a *future* full outage and recovery cycle,
  //     and that recovery then closes both, giving the first incident a duration
  //     that includes a healthy period.
  //
  // Neither is recoverable by reprocessing, because nothing reprocesses: the
  // conclusion is already recorded as fact.
  const transition = await db.transaction(async (tx) => {
    // `FOR UPDATE` on the monitor serialises two overlapping checks of the same
    // monitor, so they cannot both read the same previous check and both decide
    // to open an incident.
    const [locked] = await tx
      .select({ id: monitors.id })
      .from(monitors)
      .where(eq(monitors.id, monitor.id))
      .for("update");

    if (!locked) {
      // The monitor was deleted mid-check; there is nothing to record against.
      return null;
    }

    const prev = await tx
      .select({ success: checks.success })
      .from(checks)
      .where(eq(checks.monitorId, monitor.id))
      .orderBy(desc(checks.checkedAt))
      .limit(1);

    const decided = nextTransition(prev[0]?.success ?? null, result.success);

    await tx.insert(checks).values({
      monitorId: monitor.id,
      statusCode: result.statusCode,
      latencyMs: result.latencyMs,
      success: result.success,
      error: result.error,
    });

    await tx
      .update(monitors)
      .set({ lastCheckedAt: new Date() })
      .where(eq(monitors.id, monitor.id));

    if (decided === "down") {
      await tx.insert(incidents).values({
        monitorId: monitor.id,
        cause: result.error ?? `HTTP ${result.statusCode}`,
      });
    } else if (decided === "recovered") {
      await tx
        .update(incidents)
        .set({ resolvedAt: new Date() })
        .where(and(eq(incidents.monitorId, monitor.id), isNull(incidents.resolvedAt)));
    }

    return decided;
  });

  // The monitor was deleted while its check was in flight: the transaction wrote
  // nothing, so there is nothing to count, log or broadcast.
  if (transition === null) {
    logger.info({ monitorId: monitor.id }, "check dropped: monitor no longer exists");
    return;
  }

  // Metrics and the SSE broadcast stay outside the transaction: neither can be
  // rolled back, and holding the row lock across a publish would extend it for
  // every subscriber.
  if (transition === "down" || transition === "recovered") {
    inc("status_incidents_total", 1, { transition });
  }

  inc("status_checks_total", 1, {
    monitor_id: monitor.id,
    result: result.success ? "success" : "failure",
  });
  inc("status_check_latency_ms_sum", result.latencyMs);
  inc("status_check_latency_ms_count", 1);

  logger.info(
    {
      monitorId: monitor.id,
      slug: monitor.slug,
      url: monitor.url,
      success: result.success,
      statusCode: result.statusCode,
      latencyMs: result.latencyMs,
      transition,
    },
    "check recorded",
  );

  publish(monitor.slug, {
    type: "check",
    monitorId: monitor.id,
    success: result.success,
    statusCode: result.statusCode,
    latencyMs: result.latencyMs,
    checkedAt: new Date().toISOString(),
    transition,
  });
}
