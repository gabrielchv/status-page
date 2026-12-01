/**
 * Request-shape rules shared by every mutating route handler.
 *
 * Two independent checks, both cheap:
 *
 *  - **Origin.** A cross-origin `POST` carries `Origin`, so a mismatch is
 *    conclusive. `SameSite=Lax` on the session cookie already stops a cross-site
 *    `<form>` post, but Lax is a cookie attribute the browser applies, not
 *    something this code controls; it does not cover same-site-but-different-
 *    origin callers (another app on a sibling subdomain) or a browser that
 *    predates the attribute. The check costs a header comparison.
 *  - **Content type.** A plain HTML form can only submit
 *    `application/x-www-form-urlencoded`, `multipart/form-data` or `text/plain`.
 *    Requiring `application/json` therefore rejects every form-based forgery
 *    before the body is even parsed.
 *
 * A request that carries neither `Origin` nor `Sec-Fetch-Site` is accepted: it
 * is not a browser navigating on a user's behalf. Non-browser clients (curl, the
 * Playwright suite, the Cloud Scheduler call) have no session cookie to abuse.
 */

export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");

  if (origin) {
    try {
      // Compare `origin` (scheme + host + port), not `host`. Comparing hosts
      // alone accepts `http://status.example.com` for a request to
      // `https://status.example.com` — the same name over a downgraded scheme.
      return new URL(origin).origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  }

  const site = request.headers.get("sec-fetch-site");
  // `same-site` is deliberately not accepted: a sibling subdomain is same-site
  // for a cookie scoped to the registrable domain, so it would carry the
  // session — but it is a different origin, and the point of this check is the
  // origin.
  return site === null || site === "same-origin" || site === "none";
}

export function isJsonRequest(request: Request): boolean {
  const contentType = request.headers.get("content-type") ?? "";
  return contentType.split(";")[0]!.trim().toLowerCase() === "application/json";
}

/** Responses that must never be stored by a browser, proxy or CDN. */
export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

/**
 * The guard both checks amount to. Returns a `Response` to send when the
 * request must be refused, or `null` when it may proceed.
 *
 * Written as one function so a new route cannot implement half of it — the
 * failure mode of copy-pasted guards is a route that checks the content type
 * and forgets the origin.
 *
 * `requireJson` is opt-out only for routes with no body: a `DELETE` and a
 * bodyless logout have nothing for the content type to describe, and the origin
 * check is the part that matters there.
 */
export function rejectUnsafeRequest(
  request: Request,
  options: { requireJson?: boolean } = {},
): Response | null {
  if (!isSameOriginRequest(request)) {
    return Response.json(
      { error: "Cross-origin request refused" },
      { status: 403, headers: NO_STORE },
    );
  }

  if (options.requireJson !== false && !isJsonRequest(request)) {
    return Response.json(
      { error: "Content-Type must be application/json" },
      { status: 415, headers: NO_STORE },
    );
  }

  return null;
}

/** JSON response with the caching headers an auth-sensitive route needs. */
export function json(
  body: unknown,
  init: { status: number; headers?: Record<string, string> },
): Response {
  return Response.json(body, {
    status: init.status,
    headers: { ...NO_STORE, ...init.headers },
  });
}
