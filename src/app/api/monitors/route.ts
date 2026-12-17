import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { monitors, users } from "@/db/schema";
import { getCurrentUser } from "@/lib/session";
import { json, rejectUnsafeRequest } from "@/lib/http";
import { slugify, ensureUniqueSlug } from "@/lib/slug";
import { allowPrivateFromEnv, assertMonitoredUrl, UnsafeUrlError } from "@/lib/check/url-guard";
import { canCreateMonitor } from "@/lib/monitors/limits";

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

  // Count, slug and insert in one transaction with the user row locked.
  //
  // Every monitor is a URL this server will dial on a schedule, so the count is a
  // resource limit — but `countMonitors` followed by a separate insert is a
  // check-then-act race: parallel POSTs all read the same count and all pass.
  // Locking the user row serialises one account's creations. It cannot serialise
  // two accounts racing for the same slug, so a unique-index collision is
  // retried with the next free suffix instead of surfacing as a 500.
  const result = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("update");

    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)` })
      .from(monitors)
      .where(eq(monitors.userId, user.id));

    const decision = canCreateMonitor(Number(count));
    if (!decision.allowed) {
      return { kind: "limit" as const, decision };
    }

    const existingSlugs = await tx.select({ slug: monitors.slug }).from(monitors);
    const taken = new Set(existingSlugs.map((m) => m.slug));

    // Insert with the first free slug; if another account took it in the gap
    // between the read and the insert, the unique index rejects it and we retry
    // with the next suffix.
    for (let attempt = 0; attempt <= taken.size + 1; attempt += 1) {
      const slug = ensureUniqueSlug(slugify(parsed.data.name), taken);
      try {
        const [created] = await tx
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
        return { kind: "created" as const, monitor: created };
      } catch (error) {
        const code = (error as { code?: string; cause?: { code?: string } }).code ??
          (error as { cause?: { code?: string } }).cause?.code;
        if (code !== "23505") throw error;
        taken.add(slug);
      }
    }

    throw new Error("could not allocate a unique slug");
  });

  if (result.kind === "limit") {
    return json(
      {
        error: `Monitor limit reached (${result.decision.limit}). Delete one before adding another.`,
        limit: result.decision.limit,
      },
      { status: 409 },
    );
  }

  return json({ monitor: result.monitor }, { status: 201 });
}
