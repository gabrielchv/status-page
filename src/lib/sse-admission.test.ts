import { describe, expect, it } from "vitest";
import { acquireStreamSlot, openStreams } from "./sse-admission";

/**
 * The admission counter for the public status stream.
 *
 * Each open stream holds one Cloud Run in-flight request slot indefinitely, and
 * the service runs a single instance at the default concurrency of 80. Without a
 * cap, eighty idle status pages starve the check runner.
 */
describe("acquireStreamSlot", () => {
  // No global reset between tests: the counter is module state, and every test
  // below releases exactly the slots it took. (An earlier draft tried to "drain"
  // it with a while-loop that acquired before releasing, which is net-zero and
  // spun forever.)
  it("admits up to the limit", () => {
    const slots = [];
    for (let index = 0; index < 5; index += 1) {
      const slot = acquireStreamSlot(5);
      expect(slot).not.toBeNull();
      slots.push(slot!);
      expect(openStreams()).toBe(index + 1);
    }
    for (const slot of slots) slot.release();
  });

  it("refuses the connection past the limit", () => {
    const slots = [acquireStreamSlot(2)!, acquireStreamSlot(2)!];

    expect(acquireStreamSlot(2)).toBeNull();
    expect(openStreams()).toBe(2);

    for (const slot of slots) slot.release();
  });

  it("frees a slot when the stream is released", () => {
    const first = acquireStreamSlot(1)!;
    expect(acquireStreamSlot(1)).toBeNull();

    first.release();
    expect(openStreams()).toBe(0);
    const again = acquireStreamSlot(1);
    expect(again).not.toBeNull();
    again!.release();
  });

  it("does not go negative when release runs twice", () => {
    // Both `cancel()` and the abort signal call cleanup, and either may win.
    const slot = acquireStreamSlot(1)!;
    slot.release();
    slot.release();

    expect(openStreams()).toBe(0);
    const again = acquireStreamSlot(1);
    expect(again).not.toBeNull();
    again!.release();
  });

  it("holds the default limit below Cloud Run's concurrency", async () => {
    const { MAX_STREAMS } = await import("./sse-admission");
    expect(MAX_STREAMS).toBeGreaterThan(0);
    // Cloud Run's default is 80; the cap must leave room for the scheduler and
    // health checks to get a request slot.
    expect(MAX_STREAMS).toBeLessThan(80);
  });
});

describe("per-client cap", () => {
  it("stops one address taking the whole budget", () => {
    const client = "203.0.113.9";
    const slots = [];
    for (let i = 0; i < 3; i += 1) slots.push(acquireStreamSlot(50, client, 3));
    expect(slots.every(Boolean)).toBe(true);

    // Fourth from the same address is refused even though the global cap is far away.
    expect(acquireStreamSlot(50, client, 3)).toBeNull();
    // A different address is unaffected.
    const other = acquireStreamSlot(50, "203.0.113.10", 3);
    expect(other).not.toBeNull();

    for (const s of slots) s?.release();
    other?.release();
  });

  it("releases the per-client count on release", () => {
    const client = "203.0.113.11";
    const a = acquireStreamSlot(50, client, 1);
    expect(acquireStreamSlot(50, client, 1)).toBeNull();
    a?.release();
    const b = acquireStreamSlot(50, client, 1);
    expect(b).not.toBeNull();
    b?.release();
  });
});
