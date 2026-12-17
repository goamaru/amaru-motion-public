import { describe, expect, it } from "vitest";

import { isGoogleReauthError, needsGoogleReconnect } from "../google-reauth";

describe("Google reauthorization detection", () => {
  it("recognizes the raw API payload previously returned by Gmail routes", () => {
    expect(isGoogleReauthError({ error: "invalid_grant" })).toBe(true);
  });

  it("recognizes Google's nested token refresh response", () => {
    expect(
      isGoogleReauthError({
        response: {
          data: {
            error: "invalid_grant",
            error_description: "Token has been expired or revoked",
          },
        },
      })
    ).toBe(true);
  });

  it("does not classify an unrelated Gmail failure as a reconnect", () => {
    expect(needsGoogleReconnect(new Error("Gmail request timed out"))).toBe(false);
  });

  it("routes a token minted by a different OAuth client to reconnect", () => {
    // Google answers `unauthorized_client` when the stored refresh token was
    // issued by another client id — e.g. after credentials are rotated. The
    // only remedy is a fresh sign-in, exactly like invalid_grant.
    expect(isGoogleReauthError({ error: "unauthorized_client" })).toBe(true);
    expect(
      isGoogleReauthError({
        response: {
          data: {
            error: "unauthorized_client",
            error_description: "Unauthorized",
          },
        },
      })
    ).toBe(true);
  });

  it("routes a wrong-secret failure to reconnect instead of a raw 500", () => {
    expect(isGoogleReauthError({ error: "invalid_client" })).toBe(true);
  });

  it("still ignores an invalid_request that is not about credentials", () => {
    // invalid_request means the refresh call itself was malformed (missing
    // client id). Reconnect cannot fix a server misconfiguration, so it stays
    // a plain error for the log rather than a misleading sign-in prompt.
    expect(isGoogleReauthError({ error: "invalid_request" })).toBe(false);
  });
});
