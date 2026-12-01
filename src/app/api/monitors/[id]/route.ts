import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { monitors } from "@/db/schema";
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

const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  url: z.string().url().optional(),
  expectedStatus: z.number().int().min(100).max(599).optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
  intervalSec: z.number().int().min(30).max(3600).optional(),
  active: z.boolean().optional(),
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

  const updated = await db
    .update(monitors)
    .set({ ...parsed.data, name: parsed.data.name?.trim() })
    .where(eq(monitors.id, id))
    .returning();

  return json({ monitor: updated[0] }, { status: 200 });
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
