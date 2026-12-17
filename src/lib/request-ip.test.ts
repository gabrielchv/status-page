import { describe, expect, it } from "vitest";
import { clientIp } from "./request-ip";

function request(headers: Record<string, string>): Request {
  return new Request("https://example.test/", { headers });
}

/**
 * The address is the throttle subject for `login:ip` and `register:ip`. Cloud
 * Run appends the real client to `X-Forwarded-For`, so the leftmost entry is
 * whatever the caller sent.
 */
describe("clientIp", () => {
  it("takes the rightmost hop, which the proxy added", () => {
    expect(clientIp(request({ "x-forwarded-for": "203.0.113.9, 198.51.100.7" }))).toBe(
      "198.51.100.7",
    );
  });

  it("ignores a spoofed leftmost entry", () => {
    // An attacker prepending an arbitrary address must not win a fresh bucket.
    const real = clientIp(request({ "x-forwarded-for": "198.51.100.7" }));
    for (const spoof of ["10.0.0.1", "10.0.1.1", "172.16.0.9", "203.0.113.200"]) {
      expect(clientIp(request({ "x-forwarded-for": `${spoof}, 198.51.100.7` }))).toBe(real);
    }
  });

  it("tolerates whitespace and empty hops", () => {
    expect(clientIp(request({ "x-forwarded-for": "  198.51.100.7  " }))).toBe("198.51.100.7");
    expect(clientIp(request({ "x-forwarded-for": "10.0.0.1,,198.51.100.7" }))).toBe(
      "198.51.100.7",
    );
  });

  it("falls back to x-real-ip, then to a single shared value", () => {
    expect(clientIp(request({ "x-real-ip": "198.51.100.9" }))).toBe("198.51.100.9");
    expect(clientIp(request({}))).toBe("unknown");
  });
});
