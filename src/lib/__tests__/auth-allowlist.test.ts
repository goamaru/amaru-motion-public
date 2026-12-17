import { describe, it, expect } from "vitest";
import { isAllowedSignInEmail, ALLOWED_EMAIL_DOMAIN } from "@/lib/auth-allowlist";

describe("isAllowedSignInEmail", () => {
  it("accepts the owner's address", () => {
    expect(isAllowedSignInEmail("arturo@goamaru.com")).toBe(true);
  });

  it("accepts any mailbox on the allowed domain", () => {
    expect(isAllowedSignInEmail("kitt@goamaru.com")).toBe(true);
  });

  it("accepts mixed-case and padded addresses", () => {
    expect(isAllowedSignInEmail("Arturo@GoAmaru.COM")).toBe(true);
    expect(isAllowedSignInEmail("  arturo@goamaru.com  ")).toBe(true);
  });

  it("rejects other domains", () => {
    expect(isAllowedSignInEmail("someone@gmail.com")).toBe(false);
  });

  it("rejects lookalike domains that merely end with the allowed domain", () => {
    expect(isAllowedSignInEmail("attacker@evilgoamaru.com")).toBe(false);
  });

  it("rejects subdomains and suffixed domains", () => {
    expect(isAllowedSignInEmail("user@mail.goamaru.com")).toBe(false);
    expect(isAllowedSignInEmail("user@goamaru.com.evil.io")).toBe(false);
  });

  it("rejects missing or malformed addresses", () => {
    expect(isAllowedSignInEmail(null)).toBe(false);
    expect(isAllowedSignInEmail(undefined)).toBe(false);
    expect(isAllowedSignInEmail("")).toBe(false);
    expect(isAllowedSignInEmail("no-at-sign")).toBe(false);
    expect(isAllowedSignInEmail("@goamaru.com")).toBe(false);
    expect(isAllowedSignInEmail("arturo@")).toBe(false);
  });
});

describe("ALLOWED_EMAIL_DOMAIN", () => {
  it("is the goamaru.com workspace domain", () => {
    expect(ALLOWED_EMAIL_DOMAIN).toBe("goamaru.com");
  });
});
