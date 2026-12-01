/**
 * The client address for throttling purposes.
 *
 * Cloud Run puts the original address at the head of `x-forwarded-for`; a
 * request from a proxy chain appends to the right. Only the first entry is
 * meaningful, and only if nothing else can rewrite it — which is why this is
 * used for rate limiting and nothing else, and why the counter key is hashed.
 *
 * The header is caller-controlled in general, so a value here is a hint, not an
 * identity. Combined with a per-account throttle it raises the cost of a
 * distributed attempt without ever being the only defence.
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  return "unknown";
}
