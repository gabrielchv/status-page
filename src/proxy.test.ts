import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "./proxy";

const ORIGIN = "https://status.example.com";

function req(path: string, options: { session?: string } = {}): NextRequest {
  const headers: Record<string, string> = {};
  if (options.session) headers.cookie = `session=${options.session}`;
  return new NextRequest(`${ORIGIN}${path}`, { headers });
}

function location(response: Response): string | null {
  return response.headers.get("location");
}

describe("proxy", () => {
  it("sends an anonymous visitor from a protected page to /login", () => {
    for (const path of ["/", "/monitors", "/monitors/abc"]) {
      const response = proxy(req(path));
      expect(response.status, path).toBe(307);
      expect(location(response)).toBe(`${ORIGIN}/login`);
    }
  });

  it("lets a visitor with a cookie through, without judging the cookie", () => {
    // Presence is all middleware can know. Validity is the page's job, and
    // that separation is what keeps an expired cookie from looping.
    for (const path of ["/", "/monitors", "/login", "/register"]) {
      const response = proxy(req(path, { session: "stale-but-present" }));
      expect(location(response), path).toBeNull();
    }
  });

  it("never redirects away from the auth pages", () => {
    // The bug this locks in: redirecting on cookie presence made
    // /login -> / -> /login an infinite loop for a revoked session.
    for (const session of [undefined, "present"]) {
      for (const path of ["/login", "/register"]) {
        expect(location(proxy(req(path, { session }))), `${path} ${session}`).toBeNull();
      }
    }
  });

  it("leaves public status pages alone", () => {
    expect(location(proxy(req("/status/example")))).toBeNull();
  });
});
