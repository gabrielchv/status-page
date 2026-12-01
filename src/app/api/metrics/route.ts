import { timingSafeEqual } from "node:crypto";
import { env } from "@/env";
import { renderMetrics } from "@/lib/metrics";

export const dynamic = "force-dynamic";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Prometheus scrape endpoint, behind a token.
 *
 * The service is deployed `--allow-unauthenticated`, so this route was readable
 * by anyone: the series are labelled with `monitor_id`, which discloses how many
 * monitors exist, which of them are failing, and how often. That is inventory
 * and health data, not public status information — the public view is
 * `/status/:slug`, which shows only what its owner chose to publish.
 *
 * `METRICS_TOKEN` is the credential. When it is unset the route is open in
 * development and refuses to serve in production: silently serving private
 * metrics because a variable was forgotten is exactly the failure this is meant
 * to prevent.
 */
function presentedToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization) {
    const match = /^Bearer[ \t]+(.+)$/i.exec(authorization.trim());
    if (match) return match[1].trim();
  }

  const header = request.headers.get("x-metrics-token");
  return header ? header.trim() : null;
}

function authorized(request: Request): boolean {
  const expected = env.METRICS_TOKEN;
  if (!expected) return env.NODE_ENV !== "production";

  const presented = presentedToken(request);
  return presented !== null && safeEqual(presented, expected);
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    const unconfigured = !env.METRICS_TOKEN && env.NODE_ENV === "production";
    return new Response(
      unconfigured
        ? "metrics disabled: set METRICS_TOKEN to enable this endpoint\n"
        : "unauthorized\n",
      {
        status: unconfigured ? 503 : 401,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      },
    );
  }

  return new Response(renderMetrics(), {
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
