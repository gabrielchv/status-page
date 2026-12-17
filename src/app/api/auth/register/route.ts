import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { hashPassword } from "@/lib/password";
import { createSession } from "@/lib/session";
import { json, rejectUnsafeRequest } from "@/lib/http";
import { clientIp } from "@/lib/request-ip";
import { inc } from "@/lib/metrics";
import { peek, recordFailure, recordSignup } from "@/lib/rate-limit/store";

const bodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email(),
  password: z.string().min(8).max(200),
});

export async function POST(request: Request) {
  const refused = rejectUnsafeRequest(request);
  if (refused) return refused;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return json(
      { error: "Invalid input", details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const name = parsed.data.name.trim();
  const email = parsed.data.email.trim().toLowerCase();
  const password = parsed.data.password;
  const ip = clientIp(request);

  // Registration is the other half of account enumeration: a script walks a
  // list of emails and reads the 409s. Counting the conflicts by address makes
  // that walk expensive without touching a legitimate first sign-up.
  // Both throttles are checked before anything is created: one counts conflicts
  // (enumeration), the other counts successful sign-ups (unbounded accounts).
  const signupLock = await peek("signup:ip", ip);
  if (signupLock.locked) {
    inc("status_auth_locked_total", 1, { endpoint: "register", stage: "signup-precheck" });
    return json(
      { error: "Too many accounts created from this address. Try again later.", retryAfterSeconds: signupLock.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(signupLock.retryAfterSeconds) } },
    );
  }

  const throttle = await peek("register:ip", ip);
  if (throttle.locked) {
    inc("status_auth_locked_total", 1, { endpoint: "register", stage: "precheck" });
    return json(
      { error: "Too many attempts. Try again later.", retryAfterSeconds: throttle.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(throttle.retryAfterSeconds) } },
    );
  }

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existing[0]) {
    inc("status_auth_failures_total", 1, { endpoint: "register" });
    const after = await recordFailure("register:ip", ip);
    if (after.locked) {
      return json(
        { error: "Too many attempts. Try again later.", retryAfterSeconds: after.retryAfterSeconds },
        { status: 429, headers: { "Retry-After": String(after.retryAfterSeconds) } },
      );
    }
    return json({ error: "Email already registered" }, { status: 409 });
  }

  const passwordHash = await hashPassword(password);

  // The existence check above is a race with itself: two concurrent signups for
  // the same address both pass it and the second insert hits the unique index,
  // surfacing as a 500. Catch the constraint violation and answer 409 — through
  // the same throttle accounting as a sequential duplicate.
  let user: { id: string; email: string; name: string };
  try {
    const created = await db
      .insert(users)
      .values({ name, email, passwordHash })
      .returning({ id: users.id, email: users.email, name: users.name });
    user = created[0]!;
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } }).code ??
      (error as { cause?: { code?: string } }).cause?.code;
    if (code !== "23505") throw error;

    inc("status_auth_failures_total", 1, { endpoint: "register" });
    const after = await recordFailure("register:ip", ip);
    if (after.locked) {
      return json(
        { error: "Too many attempts. Try again later.", retryAfterSeconds: after.retryAfterSeconds },
        { status: 429, headers: { "Retry-After": String(after.retryAfterSeconds) } },
      );
    }
    return json({ error: "Email already registered" }, { status: 409 });
  }

  // Count the sign-up. Registration is free and each account brings its own
  // monitor allowance, so uncounted creation is unbounded load on the
  // single-instance check runner. The counter is incremented here, after the
  // account exists; the precheck above is what stops the next one.
  await recordSignup(ip);
  await createSession(user.id);

  return json({ id: user.id, email: user.email, name: user.name }, { status: 201 });
}
