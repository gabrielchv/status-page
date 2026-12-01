import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

/** bcrypt cost. 10 is ~50ms on current hardware: enough to make guessing slow. */
const COST = 10;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, COST);
}

export async function verifyPassword(
  plain: string,
  hash: string,
): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

/**
 * A hash of a password nobody can supply, produced once at module load.
 *
 * `bcrypt.compare` against this costs exactly what a real verification costs,
 * so the "no such user" branch can pay the same price as the "wrong password"
 * branch.
 */
const DECOY_HASH_PROMISE = bcrypt.hash(randomBytes(32).toString("hex"), COST);

/**
 * Verifies against a hash that may be absent, at the same cost either way.
 *
 * `!user || !(await verifyPassword(...))` short-circuits: when the email does
 * not exist, bcrypt never runs, and the response comes back in a few
 * milliseconds instead of ~50ms. That difference is a username oracle — an
 * attacker learns which emails have accounts without a single valid password,
 * and can then focus credential stuffing on them.
 *
 * The decoy removes the branch from the timing profile. The return value is
 * still false for a missing user, so callers keep one message for both cases.
 */
export async function verifyPasswordOrDecoy(
  plain: string,
  hash: string | null | undefined,
): Promise<boolean> {
  const decoy = await DECOY_HASH_PROMISE;
  const ok = await bcrypt.compare(plain, hash ?? decoy);
  return hash ? ok : false;
}
