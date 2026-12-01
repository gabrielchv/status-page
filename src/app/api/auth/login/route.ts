import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { verifyPasswordOrDecoy } from "@/lib/password";
import { createSession } from "@/lib/session";

const bodySchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(200),
});

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return Response.json({ error: "Invalid input" }, { status: 400 });
  }

  const email = parsed.data.email.trim().toLowerCase();
  const password = parsed.data.password;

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
    return Response.json({ error: "Invalid email or password" }, { status: 401 });
  }

  await createSession(user.id);

  return Response.json({ id: user.id, email: user.email, name: user.name });
}
