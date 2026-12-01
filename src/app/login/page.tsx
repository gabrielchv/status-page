import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { getCurrentUser } from "@/lib/session";

/**
 * The real gate for the login page.
 *
 * This used to be a client component, which meant the only thing keeping a
 * logged-in visitor off `/login` was the proxy checking that a `session` cookie
 * *exists*. Presence is not validity: with an expired or revoked session the
 * browser looped — `/login` → (cookie present) → `/` → (session invalid) →
 * `/login` → …
 *
 * Resolving the session here breaks the cycle: a valid session is redirected
 * away, an invalid one simply sees the form. The proxy keeps a cheap
 * no-cookie-at-all redirect for protected pages, which cannot loop because it
 * only fires when there is nothing to authenticate with.
 */
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/");
  return <LoginForm />;
}
