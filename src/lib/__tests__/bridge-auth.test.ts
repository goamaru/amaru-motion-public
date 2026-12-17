import { describe, it, expect } from "vitest";
import { secretsMatch } from "@/lib/bridge-auth";

describe("secretsMatch", () => {
  it("matches identical secrets", () => {
    expect(secretsMatch("abc123", "abc123")).toBe(true);
  });
  it("rejects different secrets", () => {
    expect(secretsMatch("abc123", "abc124")).toBe(false);
  });
  it("rejects different-length secrets without throwing", () => {
    expect(secretsMatch("abc", "abcdef")).toBe(false);
  });
  it("rejects empty input", () => {
    expect(secretsMatch("", "abc")).toBe(false);
    expect(secretsMatch("abc", "")).toBe(false);
  });
});
