import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword, verifyPasswordOrDecoy } from "./password";

/** Median wall-clock cost of a repeated async call, in milliseconds. */
async function medianMs(fn: () => Promise<unknown>, runs = 7): Promise<number> {
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    await fn();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

describe("verifyPassword", () => {
  it("accepts the right password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct horse");
    await expect(verifyPassword("correct horse", hash)).resolves.toBe(true);
    await expect(verifyPassword("wrong", hash)).resolves.toBe(false);
  });

  it("salts independently", async () => {
    const a = await hashPassword("same");
    const b = await hashPassword("same");
    expect(a).not.toBe(b);
  });

  it("rejects a malformed stored hash without throwing", async () => {
    await expect(verifyPassword("x", "not-a-hash")).resolves.toBe(false);
  });
});

describe("verifyPasswordOrDecoy", () => {
  it("returns false for every missing-user spelling", async () => {
    await expect(verifyPasswordOrDecoy("x", undefined)).resolves.toBe(false);
    await expect(verifyPasswordOrDecoy("x", null)).resolves.toBe(false);
    await expect(verifyPasswordOrDecoy("x", "")).resolves.toBe(false);
  });

  it("still verifies a real hash", async () => {
    const hash = await hashPassword("senha123");
    await expect(verifyPasswordOrDecoy("senha123", hash)).resolves.toBe(true);
    await expect(verifyPasswordOrDecoy("nope", hash)).resolves.toBe(false);
  });

  it("costs the same for a missing user as for a wrong password", async () => {
    // The whole point of the decoy. Before it, an unknown email answered in
    // single-digit milliseconds because bcrypt was never reached.
    const hash = await hashPassword("senha123");

    const missing = await medianMs(() => verifyPasswordOrDecoy("guess", undefined));
    const wrong = await medianMs(() => verifyPasswordOrDecoy("guess", hash));

    expect(missing).toBeGreaterThan(1);
    const ratio = Math.max(missing, wrong) / Math.min(missing, wrong);
    expect(
      ratio,
      `missing=${missing.toFixed(2)}ms wrong=${wrong.toFixed(2)}ms`,
    ).toBeLessThan(2);
  });
});
