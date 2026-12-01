import { describe, expect, it } from "vitest";
import { counterKey } from "./key";

describe("counterKey", () => {
  it("is stable for the same subject regardless of case or padding", () => {
    const secret = "s".repeat(32);
    expect(counterKey(secret, "login:email", " Alice@Example.com ")).toBe(
      counterKey(secret, "login:email", "alice@example.com"),
    );
  });

  it("separates scopes and subjects", () => {
    const secret = "s".repeat(32);
    expect(counterKey(secret, "login:email", "a@b.c")).not.toBe(
      counterKey(secret, "login:ip", "a@b.c"),
    );
    expect(counterKey(secret, "login:email", "a@b.c")).not.toBe(
      counterKey(secret, "login:email", "x@b.c"),
    );
  });

  it("does not contain the subject and changes with the secret", () => {
    const key = counterKey("secret-one", "login:email", "alice@example.com");
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(key).not.toContain("alice");
    expect(counterKey("secret-two", "login:email", "alice@example.com")).not.toBe(key);
  });
});
