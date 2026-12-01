import { NextResponse, type NextRequest } from "next/server";

/**
 * A fast path, not an authentication check.
 *
 * Middleware runs before rendering and cannot reach the database, so all it can
 * know is whether a session cookie was sent. That is enough for one job: skip
 * rendering a protected page for a visitor with no cookie at all.
 *
 * It deliberately does *not* redirect away from `/login` when a cookie exists.
 * An expired or revoked session still leaves the cookie in the browser, and
 * bouncing on presence alone produced a redirect loop with the page-level
 * session check. Whether a session is actually valid is decided by
 * `getCurrentUser()` in the pages themselves.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hasSession = request.cookies.has("session");

  const isProtected =
    pathname === "/" || pathname === "/monitors" || pathname.startsWith("/monitors/");

  if (isProtected && !hasSession) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)"],
};
