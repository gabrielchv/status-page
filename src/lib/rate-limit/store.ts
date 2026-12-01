import "server-only";
import { eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { authAttempts } from "@/db/schema";
import { env } from "@/env";
import { counterKey } from "./key";
import {
  decideLock,
  lockDurationFor,
  MAX_FAILURES,
  STALE_AFTER_MS,
  type AttemptState,
  type LockDecision,
} from "./policy";

export type ThrottleScope = "login:email" | "login:ip" | "register:ip";

export type ThrottleOutcome = LockDecision & {
  /** Failures left before the next lock, for the caller's `attemptsLeft` field. */
  remaining: number;
};

type Row = { failures: number; lockedUntil: Date | null };

export function throttleKey(scope: ThrottleScope, subject: string): string {
  return counterKey(env.AUTH_SECRET, scope, subject);
}

function toState(row: Row | undefined | null): AttemptState | null {
  if (!row) return null;
  return {
    failures: row.failures,
    lockedUntil: row.lockedUntil ? row.lockedUntil.getTime() : null,
  };
}

async function read(key: string): Promise<Row | undefined> {
  return db.query.authAttempts.findFirst({
    where: (t, { eq: is }) => is(t.key, key),
    columns: { failures: true, lockedUntil: true },
  });
}

/** Reads the current state for a subject without changing it. */
export async function peek(
  scope: ThrottleScope,
  subject: string,
  now = Date.now(),
): Promise<ThrottleOutcome> {
  const state = toState(await read(throttleKey(scope, subject)));
  return {
    ...decideLock(state, now),
    remaining: Math.max(0, MAX_FAILURES - (state?.failures ?? 0)),
  };
}

/**
 * Records one failure and returns the resulting state.
 *
 * The increment happens in the database (`failures = failures + 1`), not in
 * application code. Reading the count and writing back `count + 1` lets two
 * concurrent attempts overwrite each other, so a burst of parallel guesses
 * could cost the attacker one increment instead of ten.
 *
 * The lock is applied by a second statement keyed on the value the upsert
 * returned, so the duration always matches the failure count that was actually
 * recorded.
 */
export async function recordFailure(
  scope: ThrottleScope,
  subject: string,
  now = Date.now(),
): Promise<ThrottleOutcome> {
  const key = throttleKey(scope, subject);
  const stamp = new Date(now);

  const [incremented] = await db
    .insert(authAttempts)
    .values({ key, failures: 1, lockedUntil: null, updatedAt: stamp })
    .onConflictDoUpdate({
      target: authAttempts.key,
      set: {
        failures: sql`${authAttempts.failures} + 1`,
        updatedAt: stamp,
      },
    })
    .returning({ failures: authAttempts.failures });

  const failures = incremented?.failures ?? 1;

  if (failures < MAX_FAILURES) {
    return { locked: false, retryAfterSeconds: 0, remaining: MAX_FAILURES - failures };
  }

  const lockMs = lockDurationFor(failures);
  const lockedUntil = new Date(now + lockMs);
  await db
    .update(authAttempts)
    .set({ lockedUntil })
    .where(eq(authAttempts.key, key));

  return {
    locked: true,
    retryAfterSeconds: Math.ceil(lockMs / 1000),
    remaining: 0,
  };
}

/** Clears the counter — called after a successful login. */
export async function clearFailures(
  scope: ThrottleScope,
  subject: string,
): Promise<void> {
  await db.delete(authAttempts).where(eq(authAttempts.key, throttleKey(scope, subject)));
}

/**
 * Drops counters nobody has touched in a day.
 *
 * Best-effort and never awaited by a request: housekeeping must not be able to
 * fail a login. Without it, the table would keep one row per email or IP that
 * ever failed once.
 */
export async function pruneStaleCounters(now = Date.now()): Promise<void> {
  try {
    await db
      .delete(authAttempts)
      .where(lt(authAttempts.updatedAt, new Date(now - STALE_AFTER_MS)));
  } catch {
    // Housekeeping only.
  }
}
