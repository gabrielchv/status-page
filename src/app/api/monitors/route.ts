import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { monitors } from "@/db/schema";
import { getCurrentUser } from "@/lib/session";
import { json, rejectUnsafeRequest } from "@/lib/http";
import { slugify, ensureUniqueSlug } from "@/lib/slug";
import { allowPrivateFromEnv, assertMonitoredUrl, UnsafeUrlError } from "@/lib/check/url-guard";
import { canCreateMonitor } from "@/lib/monitors/limits";
import { countMonitors } from "@/lib/monitors/ownership";

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.string().url(),
  expectedStatus: z.number().int().min(100).max(599).optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
  intervalSec: z.number().int().min(30).max(3600).optional(),
});

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return json({ error: "Unauthorized" }, { status: 401 });

  const rows = await db
    .select()
    .from(monitors)
    .where(eq(monitors.userId, user.id));

  // One user's monitor list must never be served to the next request.
  return json({ monitors: rows }, { status: 200 });
}

export async function POST(request: Request) {
  const refused = rejectUnsafeRequest(request);
  if (refused) return refused;

  const user = await getCurrentUser();
  // Every refusal after authentication also carries no-store: a cached 401 or
  // 400 for this URL would be wrong for the next caller.
  if (!user) return json({ error: "Unauthorized" }, { status: 401 });

  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json(
      { error: "Invalid input", details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  // Every monitor is a URL this server will dial on a schedule, so the count is
  // a resource limit. Checked here rather than in the UI because the API is the
  // boundary that matters.
  const decision = canCreateMonitor(await countMonitors(user.id));
  if (!decision.allowed) {
    return json(
      {
        error: `Monitor limit reached (${decision.limit}). Delete one before adding another.`,
        limit: decision.limit,
      },
      { status: 409 },
    );
  }

  const existingSlugs = await db
    .select({ slug: monitors.slug })
    .from(monitors);
  const slug = ensureUniqueSlug(
    slugify(parsed.data.name),
    new Set(existingSlugs.map((m) => m.slug)),
  );

  // Refuse an undeliverable target at write time with a 400 the user can act on.
  // The check runner validates again at connect time, because a hostname can
  // resolve differently later.
  try {
    assertMonitoredUrl(parsed.data.url, { allowPrivate: allowPrivateFromEnv() });
  } catch (error) {
    if (error instanceof UnsafeUrlError) {
      return json({ error: error.message, code: error.code }, { status: 400 });
    }
    throw error;
  }

  const created = await db
    .insert(monitors)
    .values({
      userId: user.id,
      name: parsed.data.name.trim(),
      url: parsed.data.url,
      slug,
      expectedStatus: parsed.data.expectedStatus ?? 200,
      timeoutMs: parsed.data.timeoutMs ?? 10000,
      intervalSec: parsed.data.intervalSec ?? 60,
    })
    .returning();

  return json({ monitor: created[0] }, { status: 201 });
}
