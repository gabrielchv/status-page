import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import { and, eq, gte, lt } from "drizzle-orm";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { generateSessionToken, hashToken } from "@/lib/session-token";

export { hashToken };

const SESSION_COOKIE = "session";
/** Absolute lifetime of a session. There is no sliding renewal: a session either
 *  authenticates within this window or it does not. */
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Expired rows are deleted opportunistically, at most once per this interval. */
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

const cookieOptions = (expiresAt: Date) => ({
  httpOnly: true as const,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  expires: expiresAt,
  path: "/",
  priority: "high" as const,
});

let lastPrune = 0;

/**
 * Deletes expired sessions. Cheap, indexed, and idempotent; throttled so a busy
 * instance does not run it on every login. Rows are already ignored by the
 * `expiresAt` filter on read, so this is housekeeping, not correctness.
 */
async function pruneExpiredSessions(): Promise<void> {
  const now = Date.now();
  if (now - lastPrune < PRUNE_INTERVAL_MS) return;
  lastPrune = now;
  try {
    await db.delete(sessions).where(lt(sessions.expiresAt, new Date(now)));
  } catch {
    // Housekeeping must never fail a login.
    lastPrune = 0;
  }
}

/**
 * Issues a new session and points the cookie at it.
 *
 * Any session the browser already presented is destroyed first. That is session
 * *rotation*, and it is what makes session fixation pointless: an attacker who
 * plants a known session id before the victim logs in does not end up holding
 * the authenticated session, because the id changes at the moment privilege
 * changes. It also means switching accounts cannot leave the previous account's
 * session alive behind the new cookie.
 */
export async function createSession(userId: string): Promise<void> {
  const cookieStore = await cookies();
  const previous = cookieStore.get(SESSION_COOKIE)?.value;
  if (previous) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(previous)));
  }

  const token = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    expiresAt,
  });

  cookieStore.set(SESSION_COOKIE, token, cookieOptions(expiresAt));

  await pruneExpiredSessions();
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;

  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }

  cookieStore.delete(SESSION_COOKIE);
}

export const getCurrentUser = cache(async () => {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;

  if (!token) return null;

  const rows = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        gte(sessions.expiresAt, new Date()),
      ),
    )
    .limit(1);

  return rows[0] ?? null;
});
