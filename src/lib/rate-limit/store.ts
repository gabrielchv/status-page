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

export type ThrottleScope = "login:email" | "login:ip" | "register:ip" | "signup:ip";

/**
 * Successful sign-ups allowed from one address before it is throttled, and for
 * how long.
 *
 * `register:ip` counted only *conflicts*, so a script creating accounts with
 * fresh addresses was never counted at all: unlimited accounts, each allowed
 * fifty monitors, all checked by a single-instance runner. This is a rate limit
 * on the success path, separate from the failure lockout, with a window long
 * enough that a shared office address is not punished for a few colleagues.
 */
const SIGNUP_LIMIT = 10;
const SIGNUP_LOCK_MS = 60 * 60 * 1000;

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

/**
 * Counts one successful sign-up from an address, and throttles past the limit.
 *
 * Shares the `auth_attempts` table with the failure counters but uses its own
 * scope, so a burst of failed logins and a burst of new accounts do not consume
 * each other's budget.
 */
export async function recordSignup(
  subject: string,
  now = Date.now(),
): Promise<ThrottleOutcome> {
  const key = throttleKey("signup:ip", subject);
  const stamp = new Date(now);

  const [incremented] = await db
    .insert(authAttempts)
    .values({ key, failures: 1, lockedUntil: null, updatedAt: stamp })
    .onConflictDoUpdate({
      target: authAttempts.key,
      set: { failures: sql`${authAttempts.failures} + 1`, updatedAt: stamp },
    })
    .returning({ failures: authAttempts.failures });

  const failures = incremented?.failures ?? 1;

  if (failures <= SIGNUP_LIMIT) {
    return { locked: false, retryAfterSeconds: 0, remaining: SIGNUP_LIMIT - failures };
  }

  const lockedUntil = new Date(now + SIGNUP_LOCK_MS);
  await db.update(authAttempts).set({ lockedUntil }).where(eq(authAttempts.key, key));

  return {
    locked: true,
    retryAfterSeconds: Math.ceil(SIGNUP_LOCK_MS / 1000),
    remaining: 0,
  };
}

/**
 * Reserves one attempt against a subject, before the password is checked.
 *
 * `peek` followed by `recordFailure` is a check-then-act race: a burst of
 * parallel guesses all pass the precheck before any of them records a failure,
 * so the threshold does not bound concurrent attempts. This increments
 * atomically first and refuses once the allowance is spent, so the Nth parallel
 * request sees the Nth count.
 *
 * Because it counts *attempts* rather than failures, a successful login clears
 * the counter (as before). `MAX_FAILURES` attempts are allowed; the next one is
 * locked for the escalating duration.
 */
export async function consumeAttempt(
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
      set: { failures: sql`${authAttempts.failures} + 1`, updatedAt: stamp },
    })
    .returning({ failures: authAttempts.failures, lockedUntil: authAttempts.lockedUntil });

  const failures = incremented?.failures ?? 1;
  const lockedUntil = incremented?.lockedUntil ? incremented.lockedUntil.getTime() : 0;

  if (lockedUntil > now) {
    return {
      locked: true,
      retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000),
      remaining: 0,
    };
  }

  // Attempts 1..MAX_FAILURES are checked; the one after that is refused and
  // locked. `failures - 1` keeps the first lock at the 30s step.
  if (failures > MAX_FAILURES) {
    const lockMs = lockDurationFor(failures - 1);
    await db
      .update(authAttempts)
      .set({ lockedUntil: new Date(now + lockMs) })
      .where(eq(authAttempts.key, key));
    return { locked: true, retryAfterSeconds: Math.ceil(lockMs / 1000), remaining: 0 };
  }

  return { locked: false, retryAfterSeconds: 0, remaining: MAX_FAILURES - failures };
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
