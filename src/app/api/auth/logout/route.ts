import { json, rejectUnsafeRequest } from "@/lib/http";
import { destroySession } from "@/lib/session";

export async function POST(request: Request) {
  // No body on a logout, so the origin check is the meaningful half.
  const refused = rejectUnsafeRequest(request, { requireJson: false });
  if (refused) return refused;

  await destroySession();
  return json({ ok: true }, { status: 200 });
}
