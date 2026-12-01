import { describe, expect, it } from "vitest";
import {
  afterFailure,
  decideLock,
  LOCK_STEPS_MS,
  lockDurationFor,
  MAX_FAILURES,
  remainingAttempts,
} from "./policy";

const T = 1_800_000_000_000;

describe("lockDurationFor", () => {
  it("starts at 30 seconds and never shortens", () => {
    expect(lockDurationFor(MAX_FAILURES)).toBe(30_000);
    let previous = 0;
    for (let failures = MAX_FAILURES; failures <= MAX_FAILURES + 10; failures++) {
      const duration = lockDurationFor(failures);
      expect(duration).toBeGreaterThanOrEqual(previous);
      previous = duration;
    }
  });

  it("caps at fifteen minutes", () => {
    expect(lockDurationFor(500)).toBe(LOCK_STEPS_MS.at(-1));
  });
});

describe("afterFailure", () => {
  it("does not lock before the threshold", () => {
    let state = null;
    for (let i = 1; i < MAX_FAILURES; i++) {
      const { next, decision } = afterFailure(state, T);
      expect(decision.locked).toBe(false);
      state = next;
    }
    expect(remainingAttempts(state)).toBe(1);
  });

  it("locks on the threshold failure and reports the wait", () => {
    let state = null;
    for (let i = 1; i <= MAX_FAILURES; i++) {
      state = afterFailure(state, T).next;
    }
    expect(decideLock(state, T).locked).toBe(true);
    expect(decideLock(state, T).retryAfterSeconds).toBe(30);
  });

  it("escalates instead of resetting when the attacker keeps going", () => {
    let state = null;
    for (let i = 1; i <= MAX_FAILURES; i++) state = afterFailure(state, T).next;

    const second = afterFailure(state, T + 31_000);
    expect(second.decision.retryAfterSeconds).toBe(60);

    const third = afterFailure(second.next, T + 31_000 + 61_000);
    expect(third.decision.retryAfterSeconds).toBe(120);
  });

  it("clears once the deadline passes", () => {
    let state = null;
    for (let i = 1; i <= MAX_FAILURES; i++) state = afterFailure(state, T).next;

    expect(decideLock(state, T + 29_000).locked).toBe(true);
    expect(decideLock(state, T + 30_001).locked).toBe(false);
  });
});

describe("remainingAttempts", () => {
  it("is the full budget for an unseen subject", () => {
    expect(remainingAttempts(null)).toBe(MAX_FAILURES);
  });

  it("never goes negative", () => {
    expect(remainingAttempts({ failures: 99, lockedUntil: null })).toBe(0);
  });
});
