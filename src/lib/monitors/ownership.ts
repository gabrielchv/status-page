import "server-only";
import { and, count, eq } from "drizzle-orm";
import { db } from "@/db";
import { monitors } from "@/db/schema";

/**
 * Loading a monitor that the caller is allowed to touch.
 *
 * PATCH and DELETE each used to repeat this by hand: select the owner, 404 when
 * the row is missing, 403 when it belongs to someone else. That is three chances
 * per route to get the order wrong — and getting it wrong is how one user ends
 * up reading or deleting another user's monitor.
 *
 * Modelled as an explicit failure instead of a nullable return, so a caller
 * cannot forget the check: the only way to reach the row is through a function
 * that has already decided the caller may have it.
 */
export class MonitorNotFoundError extends Error {
  constructor() {
    super("monitor not found");
    this.name = "MonitorNotFoundError";
  }
}

export class MonitorForbiddenError extends Error {
  constructor() {
    super("monitor belongs to another account");
    this.name = "MonitorForbiddenError";
  }
}

export async function requireOwnedMonitor(userId: string, monitorId: string) {
  const row = await db.query.monitors.findFirst({
    where: (t, { eq: is }) => is(t.id, monitorId),
  });

  if (!row) throw new MonitorNotFoundError();
  if (row.userId !== userId) throw new MonitorForbiddenError();
  return row;
}

/** How many monitors an account owns — a `count(*)`, not a list. */
export async function countMonitors(userId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(monitors)
    .where(eq(monitors.userId, userId));
  return Number(row?.total ?? 0);
}

export async function deleteOwnedMonitor(userId: string, monitorId: string): Promise<void> {
  await db
    .delete(monitors)
    .where(and(eq(monitors.id, monitorId), eq(monitors.userId, userId)));
}
