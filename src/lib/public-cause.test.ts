import { describe, expect, it } from "vitest";
import { publicCause, publicStatus } from "./public-cause";

/**
 * `/api/status/<slug>` is unauthenticated. The incident cause and the last
 * check's error are rendered on that page, and both hold raw runner output, which
 * for a network failure names the internal address it failed to reach.
 */
describe("publicCause", () => {
  it("does not leak an address from a connection error", () => {
    const raw = "connect ECONNREFUSED 10.1.2.3:8080";
    const cause = publicCause(raw);

    expect(cause).toBe("Connection failed");
    expect(cause).not.toContain("10.1.2.3");
    expect(cause).not.toContain("8080");
  });

  it("does not leak the hostname the SSRF guard resolved", () => {
    // This message is produced by the guard itself and contains both the
    // requested hostname and the private address it resolved to.
    const raw =
      'endpoint host "db.internal" resolved to 10.0.0.5, which is in a private or reserved range';
    const cause = publicCause(raw);

    expect(cause).toBe("Target refused by policy");
    expect(cause).not.toContain("db.internal");
    expect(cause).not.toContain("10.0.0.5");
  });

  it("summarises each family without echoing the message", () => {
    expect(publicCause("timed out after 10000ms")).toBe("Timed out");
    expect(publicCause("getaddrinfo ENOTFOUND example.test")).toBe("DNS failure");
    expect(publicCause("socket hang up")).toBe("Connection failed");
    expect(publicCause("certificate has expired")).toBe("TLS error");
    expect(publicCause("HTTP 500")).toBe("Unexpected status");
  });

  it("reduces an unrecognised error to a category rather than passing it through", () => {
    // A summariser that echoed anything it did not recognise would leak the next
    // error shape too.
    const raw = "weird internal failure in zone us-central1-b behind 192.168.4.9";
    const cause = publicCause(raw);

    expect(cause).toBe("Check failed");
    expect(cause).not.toContain("192.168");
  });

  it("passes null through", () => {
    expect(publicCause(null)).toBeNull();
  });
});

describe("publicStatus", () => {
  const raw = {
    name: "Example",
    url: "https://example.com",
    slug: "example",
    status: "down" as const,
    lastCheck: {
      statusCode: null,
      latencyMs: 12,
      success: false,
      error: "connect ECONNREFUSED 10.1.2.3:8080",
      checkedAt: new Date(),
    },
    uptime: {},
    openIncident: {
      id: "i1",
      cause: "connect ECONNREFUSED 10.1.2.3:8080",
      startedAt: new Date(),
      resolvedAt: null,
    },
    recentIncidents: [
      { id: "i2", cause: "host \"db.internal\" resolved to 10.0.0.5", startedAt: new Date(), resolvedAt: new Date() },
    ],
  };

  it("sanitises every cause in the payload", () => {
    const safe = publicStatus(raw);

    // lastCheck.error and openIncident.cause both hold the ECONNREFUSED text;
    // the older incident holds the guard's resolution message.
    expect(safe.lastCheck?.error).toBe("Connection failed");
    expect(safe.openIncident?.cause).toBe("Connection failed");
    expect(safe.recentIncidents[0].cause).toBe("Target refused by policy");

    const serialised = JSON.stringify(safe);
    expect(serialised).not.toContain("10.1.2.3");
    expect(serialised).not.toContain("10.0.0.5");
    expect(serialised).not.toContain("db.internal");
  });

  it("keeps the fields the page needs", () => {
    const safe = publicStatus(raw);

    expect(safe.name).toBe("Example");
    expect(safe.status).toBe("down");
    expect(safe.lastCheck?.latencyMs).toBe(12);
    expect(safe.openIncident?.id).toBe("i1");
  });

  it("handles an empty history", () => {
    const empty = publicStatus({
      ...raw,
      lastCheck: null,
      openIncident: null,
      recentIncidents: [],
    });

    expect(empty.lastCheck).toBeNull();
    expect(empty.openIncident).toBeNull();
    expect(empty.recentIncidents).toEqual([]);
  });
});
