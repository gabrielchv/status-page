/**
 * The client address for throttling purposes.
 *
 * Cloud Run **appends** the address it sees to whatever `X-Forwarded-For` the
 * caller sent, so a request carrying `X-Forwarded-For: 1.2.3.<random>` arrives
 * here as `1.2.3.<random>, <real client ip>`. The leftmost entry is entirely
 * caller-chosen; reading it meant an attacker could rotate the header per
 * request and get a fresh throttle bucket every time, which defeats both
 * `login:ip` and `register:ip` (password spraying, and unlimited email
 * enumeration through the 409/201 difference).
 *
 * The address the trusted proxy added is the rightmost entry. This assumes the
 * documented single Cloud Run front end; a deeper proxy chain would need the
 * hop count to grow with it.
 *
 * The header is still only a hint, not an identity — combined with the
 * per-account throttle it raises the cost of a distributed attempt without
 * being the only defence. The counter key is hashed, so the address never lands
 * in the table in the clear.
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((hop) => hop.trim())
      .filter(Boolean);
    const last = hops.at(-1);
    if (last) return last;
  }

  // Only meaningful outside Cloud Run, where the header is always set.
  const realIp = request.headers.get("x-real-ip");
  if (realIp?.trim()) return realIp.trim();

  return "unknown";
}
