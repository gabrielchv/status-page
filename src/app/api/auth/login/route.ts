import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { verifyPasswordOrDecoy } from "@/lib/password";
import { createSession } from "@/lib/session";
import { json, rejectUnsafeRequest } from "@/lib/http";
import { clientIp } from "@/lib/request-ip";
import { inc } from "@/lib/metrics";
import { clearFailures, consumeAttempt, peek, recordFailure } from "@/lib/rate-limit/store";

const bodySchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(200),
});

/** A refused attempt, with the wait the client should honour. */
function locked(retryAfterSeconds: number): Response {
  return json(
    { error: "Too many attempts. Try again later.", retryAfterSeconds },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
  );
}

export async function POST(request: Request) {
  const refused = rejectUnsafeRequest(request);
  if (refused) return refused;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return json({ error: "Invalid input" }, { status: 400 });
  }

  const email = parsed.data.email.trim().toLowerCase();
  const password = parsed.data.password;
  const ip = clientIp(request);

  // Reserve the attempt before touching the users table: an atomic increment
  // (not a separate peek) so a parallel burst cannot all pass the precheck
  // before any failure is recorded. No password is checked, and no bcrypt is
  // paid, while a lock is in force.
  // The per-email counter reserves the attempt atomically, so parallel guesses
  // cannot all slip past it. The per-IP counter still counts only *failures*:
  // counting every attempt would lock an address after a handful of successful
  // sign-ins, and clearing on success would let an attacker reset it by logging
  // into their own account.
  const emailThrottle = await consumeAttempt("login:email", email);
  const ipThrottle = await peek("login:ip", ip);
  const active = emailThrottle.locked ? emailThrottle : ipThrottle.locked ? ipThrottle : null;

  if (active) {
    inc("status_auth_locked_total", 1, { endpoint: "login", stage: "precheck" });
    return locked(active.retryAfterSeconds);
  }

  const rows = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  const user = rows[0];

  // Always pay for one bcrypt comparison, even when the email is unknown.
  // `!user || !(await verifyPassword(...))` short-circuits, so a missing account
  // answered in a few milliseconds and a real one in ~50ms — a timing oracle
  // that turns the login form into an account-enumeration endpoint. The decoy
  // hash levels the cost; see src/lib/password.ts.
  const passwordOk = await verifyPasswordOrDecoy(password, user?.passwordHash);

  if (!user || !passwordOk) {
    // The per-email attempt is already counted by `consumeAttempt`; the per-IP
    // counter records the failure here and may lock the address.
    const ipAfter = await recordFailure("login:ip", ip);

    inc("status_auth_failures_total", 1, { endpoint: "login" });

    if (ipAfter.locked) {
      inc("status_auth_locked_total", 1, { endpoint: "login", stage: "threshold" });
      return locked(ipAfter.retryAfterSeconds);
    }

    return json(
      {
        error: "Invalid email or password",
        attemptsLeft: Math.min(emailThrottle.remaining, ipAfter.remaining),
      },
      { status: 401 },
    );
  }

  await clearFailures("login:email", email);
  await createSession(user.id);

  return json({ id: user.id, email: user.email, name: user.name }, { status: 200 });
}
