import { describe, expect, it } from "vitest";
import {
  isJsonRequest,
  isSameOriginRequest,
  NO_STORE,
  rejectUnsafeRequest,
} from "./http";

const TARGET = "https://status.example.com/api/monitors";

function req(headers: Record<string, string>, method = "POST"): Request {
  return new Request(TARGET, { method, headers });
}

describe("isSameOriginRequest", () => {
  it("accepts a matching origin", () => {
    expect(isSameOriginRequest(req({ origin: "https://status.example.com" }))).toBe(true);
  });

  it("rejects a different origin, port or scheme", () => {
    for (const origin of [
      "https://evil.example",
      "https://status.example.com:8443",
      "http://status.example.com",
      "null",
    ]) {
      expect(isSameOriginRequest(req({ origin })), origin).toBe(false);
    }
  });

  it("falls back to Sec-Fetch-Site when Origin is absent", () => {
    expect(isSameOriginRequest(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOriginRequest(req({ "sec-fetch-site": "none" }))).toBe(true);
    expect(isSameOriginRequest(req({ "sec-fetch-site": "cross-site" }))).toBe(false);
    // A sibling subdomain is same-site but a different origin, and the session
    // cookie is scoped to the registrable domain — so it must not pass.
    expect(isSameOriginRequest(req({ "sec-fetch-site": "same-site" }))).toBe(false);
  });

  it("accepts a request with no browser headers at all", () => {
    // curl, Playwright and the scheduler have no session cookie to abuse.
    expect(isSameOriginRequest(req({}))).toBe(true);
  });
});

describe("isJsonRequest", () => {
  it("accepts application/json with parameters", () => {
    expect(isJsonRequest(req({ "content-type": "application/json" }))).toBe(true);
    expect(isJsonRequest(req({ "content-type": "application/json; charset=utf-8" }))).toBe(true);
  });

  it("rejects the three content types a form can submit", () => {
    for (const type of [
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data",
    ]) {
      expect(isJsonRequest(req({ "content-type": type })), type).toBe(false);
    }
    expect(isJsonRequest(req({}))).toBe(false);
  });
});

describe("rejectUnsafeRequest", () => {
  it("refuses a cross-origin request with 403", async () => {
    const response = rejectUnsafeRequest(
      req({ origin: "https://evil.example", "content-type": "application/json" }),
    );
    expect(response?.status).toBe(403);
    expect(response?.headers.get("cache-control")).toBe(NO_STORE["Cache-Control"]);
  });

  it("refuses a form-shaped body with 415", async () => {
    const response = rejectUnsafeRequest(
      req({ origin: "https://status.example.com", "content-type": "text/plain" }),
    );
    expect(response?.status).toBe(415);
  });

  it("lets a legitimate JSON request through", () => {
    expect(
      rejectUnsafeRequest(
        req({ origin: "https://status.example.com", "content-type": "application/json" }),
      ),
    ).toBeNull();
  });

  it("skips the content-type check only when the route has no body", () => {
    const bodyless = req({ origin: "https://status.example.com" }, "DELETE");
    expect(rejectUnsafeRequest(bodyless)?.status).toBe(415);
    expect(rejectUnsafeRequest(bodyless, { requireJson: false })).toBeNull();
  });
});
