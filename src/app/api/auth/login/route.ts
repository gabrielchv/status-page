import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { verifyPasswordOrDecoy } from "@/lib/password";
import { createSession } from "@/lib/session";
import { json, rejectUnsafeRequest } from "@/lib/http";
import { clientIp } from "@/lib/request-ip";
import { inc } from "@/lib/metrics";
import { clearFailures, peek, recordFailure } from "@/lib/rate-limit/store";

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

  // Throttle before touching the users table: no password is checked, and no
  // bcrypt is paid, while a lock is in force.
  const emailThrottle = await peek("login:email", email);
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
    // Both counters move: the account one stops targeted guessing, the address
    // one stops one client from spraying a different email per attempt.
    const emailAfter = await recordFailure("login:email", email);
    const ipAfter = await recordFailure("login:ip", ip);
    const lock = emailAfter.locked ? emailAfter : ipAfter.locked ? ipAfter : null;

    inc("status_auth_failures_total", 1, { endpoint: "login" });

    if (lock) {
      inc("status_auth_locked_total", 1, { endpoint: "login", stage: "threshold" });
      return locked(lock.retryAfterSeconds);
    }

    return json(
      {
        error: "Invalid email or password",
        attemptsLeft: Math.min(emailAfter.remaining, ipAfter.remaining),
      },
      { status: 401 },
    );
  }

  await clearFailures("login:email", email);
  await createSession(user.id);

  return json({ id: user.id, email: user.email, name: user.name }, { status: 200 });
}
