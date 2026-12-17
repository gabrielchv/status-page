import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { incidents, monitors } from "@/db/schema";
import { getCurrentUser } from "@/lib/session";
import { json, rejectUnsafeRequest } from "@/lib/http";
import { allowPrivateFromEnv, assertMonitoredUrl, UnsafeUrlError } from "@/lib/check/url-guard";
import {
  deleteOwnedMonitor,
  MonitorForbiddenError,
  MonitorNotFoundError,
  requireOwnedMonitor,
} from "@/lib/monitors/ownership";

/** Maps the ownership failures onto the HTTP answers the client expects. */
function ownershipFailure(error: unknown): Response | null {
  if (error instanceof MonitorNotFoundError) {
    return json({ error: "Not found" }, { status: 404 });
  }
  if (error instanceof MonitorForbiddenError) {
    return json({ error: "Forbidden" }, { status: 403 });
  }
  return null;
}

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    url: z.string().url().optional(),
    expectedStatus: z.number().int().min(100).max(599).optional(),
    timeoutMs: z.number().int().min(1000).max(120000).optional(),
    intervalSec: z.number().int().min(60).max(3600).optional(),
    active: z.boolean().optional(),
  })
  // Every field is optional, so `{}` parses. It then builds an update with no
  // columns and Drizzle throws `No values to set` — a 500 for what is plainly a
  // bad request. Asking for a change without naming one is a 400.
  .refine((value) => Object.keys(value).length > 0, {
    message: "at least one field must be provided",
  });

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = rejectUnsafeRequest(request);
  if (refused) return refused;

  const user = await getCurrentUser();
  if (!user) return json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;

  try {
    await requireOwnedMonitor(user.id, id);
  } catch (error) {
    const failure = ownershipFailure(error);
    if (failure) return failure;
    throw error;
  }

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json({ error: "Invalid input" }, { status: 400 });
  }

  // A URL change is the same SSRF surface as creation, so it gets the same check.
  if (parsed.data.url) {
    try {
      assertMonitoredUrl(parsed.data.url, { allowPrivate: allowPrivateFromEnv() });
    } catch (error) {
      if (error instanceof UnsafeUrlError) {
        return json({ error: error.message, code: error.code }, { status: 400 });
      }
      throw error;
    }
  }

  const updated = await db.transaction(async (tx) => {
    const [monitor] = await tx
      .update(monitors)
      .set({ ...parsed.data, name: parsed.data.name?.trim() })
      .where(eq(monitors.id, id))
      .returning();

    // Pausing stops the checks, and the only code that ever resolved an incident
    // was the down->up branch of a check. With no more checks there is no more
    // down->up, so an incident that was open when the owner paused stayed open
    // forever: the public page showed "Service disruption ... Ongoing" and kept
    // counting up, days after anyone was watching. Closing it here, in the same
    // transaction as the pause, is the only place that can.
    if (parsed.data.active === false) {
      await tx
        .update(incidents)
        .set({ resolvedAt: new Date() })
        .where(and(eq(incidents.monitorId, id), isNull(incidents.resolvedAt)));
    }

    return monitor;
  });

  return json({ monitor: updated }, { status: 200 });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  // A DELETE carries no body, so the origin check is the meaningful half.
  const refused = rejectUnsafeRequest(request, { requireJson: false });
  if (refused) return refused;

  const user = await getCurrentUser();
  if (!user) return json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;

  try {
    await requireOwnedMonitor(user.id, id);
  } catch (error) {
    const failure = ownershipFailure(error);
    if (failure) return failure;
    throw error;
  }

  await deleteOwnedMonitor(user.id, id);

  return json({ ok: true }, { status: 200 });
}
