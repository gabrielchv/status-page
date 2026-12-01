import { createHash, randomBytes } from "node:crypto";

/**
 * Session identifiers, free of any request or database dependency.
 *
 * Kept out of `session.ts` on purpose: that module is marked `server-only` and
 * imports `next/headers`, which makes it impossible to load in a plain test.
 * The rules that a security review cares about — how long a token is, and that
 * the database only ever sees a digest — are pure and belong somewhere they can
 * be tested directly.
 */

/** 256 bits of entropy, URL-safe so it survives a cookie round-trip untouched. */
export const SESSION_TOKEN_BYTES = 32;

export function generateSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString("base64url");
}

/**
 * SHA-256 of the token, which is what the `sessions` table stores.
 *
 * A database dump then yields no usable cookie: the digest cannot be turned
 * back into the token, and the token space is far too large to search.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
