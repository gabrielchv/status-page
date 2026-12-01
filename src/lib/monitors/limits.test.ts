import { describe, expect, it } from "vitest";
import { canCreateMonitor, MAX_MONITORS_PER_USER } from "./limits";

describe("canCreateMonitor", () => {
  it("allows an account below the cap", () => {
    expect(canCreateMonitor(0)).toEqual({ allowed: true });
    expect(canCreateMonitor(MAX_MONITORS_PER_USER - 1)).toEqual({ allowed: true });
  });

  it("refuses at and above the cap", () => {
    expect(canCreateMonitor(MAX_MONITORS_PER_USER)).toEqual({
      allowed: false,
      limit: MAX_MONITORS_PER_USER,
    });
    expect(canCreateMonitor(MAX_MONITORS_PER_USER + 100).allowed).toBe(false);
  });
});
