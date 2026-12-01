import { createHmac } from "node:crypto";

/**
 * Turns a subject (an email, an IP) into an opaque counter key.
 *
 * Counters live in a table, so storing the email or IP in the clear would build
 * a log of who tried to log in and from where. An HMAC keyed with `AUTH_SECRET`
 * makes the key stable for the same subject and useless without the secret —
 * which is also the honest use of a secret the configuration already required.
 *
 * Truncated to 32 hex characters: collision risk in a table of this size is
 * negligible, and it halves the index.
 */
export function counterKey(secret: string, scope: string, subject: string): string {
  return createHmac("sha256", secret)
    .update(`${scope}:${subject.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
}
