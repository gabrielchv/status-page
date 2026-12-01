import { describe, expect, it } from "vitest";
import { generateSessionToken, hashToken } from "./session-token";

/**
 * Session storage is a database concern, so the cookie-and-DB half of
 * `createSession` is covered by the end-to-end flow. What can be pinned here is
 * the shape of the stored identifier: the raw token must never be what the
 * database holds.
 */
describe("generateSessionToken", () => {
  it("is URL-safe and full length", () => {
    const token = generateSessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("never repeats", () => {
    const tokens = new Set(Array.from({ length: 200 }, generateSessionToken));
    expect(tokens.size).toBe(200);
  });
});

describe("hashToken", () => {
  it("is a fixed-length hex digest, not the token itself", () => {
    const token = "a-raw-session-token";
    const hashed = hashToken(token);

    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
    expect(hashed).not.toContain(token);
  });

  it("is deterministic, so lookup by hash works", () => {
    expect(hashToken("same")).toBe(hashToken("same"));
  });

  it("separates tokens that differ by one character", () => {
    expect(hashToken("token-a")).not.toBe(hashToken("token-b"));
  });
});
