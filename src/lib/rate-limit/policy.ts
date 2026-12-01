/**
 * Lockout policy for authentication endpoints, as pure data and functions.
 *
 * Two goals pull against each other: make guessing expensive, and do not hand
 * an attacker a way to lock a real user out. The compromise is to escalate —
 * a first burst costs half a minute, sustained abuse climbs to fifteen where it
 * is expensive for the attacker and rare for anyone else.
 */

/** Failures allowed before the first lock. */
export const MAX_FAILURES = 5;

/** Lock length for each failure past MAX_FAILURES, capped at the last entry. */
export const LOCK_STEPS_MS = [30_000, 60_000, 120_000, 300_000, 900_000] as const;

/** A counter nobody has touched for this long says nothing about current abuse. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export type AttemptState = {
  failures: number;
  lockedUntil: number | null;
};

export type LockDecision = {
  /** True when this request must be refused before any password is checked. */
  locked: boolean;
  /** Seconds until the lock clears; 0 when not locked. */
  retryAfterSeconds: number;
};

/** How long the n-th consecutive failure locks for. */
export function lockDurationFor(failures: number): number {
  const step = Math.min(
    Math.max(failures, MAX_FAILURES) - MAX_FAILURES,
    LOCK_STEPS_MS.length - 1,
  );
  return LOCK_STEPS_MS[step];
}

export function decideLock(
  state: AttemptState | null,
  now: number,
): LockDecision {
  const lockedUntil = state?.lockedUntil ?? 0;
  if (lockedUntil > now) {
    return {
      locked: true,
      retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000),
    };
  }
  return { locked: false, retryAfterSeconds: 0 };
}

/**
 * The state after one failed attempt.
 *
 * The counter is deliberately *not* reset when a lock is applied: otherwise
 * every five failures would cost the attacker another 30 seconds instead of
 * climbing, and a distributed attempt would never reach the expensive end of
 * the ladder. Only a successful login resets it.
 */
export function afterFailure(
  state: AttemptState | null,
  now: number,
): { next: AttemptState; decision: LockDecision } {
  const failures = (state?.failures ?? 0) + 1;

  if (failures >= MAX_FAILURES) {
    const lockMs = lockDurationFor(failures);
    return {
      next: { failures, lockedUntil: now + lockMs },
      decision: { locked: true, retryAfterSeconds: Math.ceil(lockMs / 1000) },
    };
  }

  return {
    next: { failures, lockedUntil: null },
    decision: { locked: false, retryAfterSeconds: 0 },
  };
}

/** Failures remaining before the next lock is applied. */
export function remainingAttempts(state: AttemptState | null): number {
  const failures = state?.failures ?? 0;
  return Math.max(0, MAX_FAILURES - failures);
}
