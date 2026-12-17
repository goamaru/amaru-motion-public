import http from "node:http";
import type { AddressInfo } from "node:net";
import { format } from "node:util";
import { google } from "googleapis";
import { describe, expect, it } from "vitest";
import { errorForLog } from "@/lib/log-error";
import { failedTokenRefresh } from "./fixtures/google-refresh-error";

const TOKEN = "1//refresh-token-that-must-stay-out-of-logs";

describe("errorForLog", () => {
  it("keeps what went wrong with a failed token refresh, and leaves its request behind", () => {
    const summary = errorForLog(failedTokenRefresh(TOKEN));

    expect(summary).toEqual({ message: "backendError", status: 503, code: 503 });
    expect(format("Failed to fetch inbox:", summary)).not.toContain(TOKEN);
  });

  it("keeps a network failure's code", () => {
    const reset = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });

    expect(errorForLog(reset)).toEqual({ message: "socket hang up", code: "ECONNRESET" });
  });

  it("turns anything thrown that isn't an Error into text", () => {
    expect(errorForLog("quota exceeded")).toBe("quota exceeded");
    expect(errorForLog(undefined)).toBe("undefined");
  });

  it("keeps the token out when Google's own client fails a refresh", async () => {
    // Google's token endpoint, played locally: the refresh token was revoked.
    const server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const auth = new google.auth.OAuth2({
        clientId: "motion.apps.googleusercontent.com",
        clientSecret: "client-secret",
        endpoints: { oauth2TokenUrl: `http://127.0.0.1:${port}/token` },
      });
      auth.setCredentials({ access_token: "expired", refresh_token: TOKEN, expiry_date: 1 });
      const error = await auth.getAccessToken().then(
        () => null,
        (caught: unknown) => caught,
      );

      const summary = errorForLog(error);
      expect(summary).toMatchObject({ message: "invalid_grant", status: 400 });
      expect(format("Token refresh failed:", summary)).not.toContain(TOKEN);
    } finally {
      server.close();
    }
  });
});
