import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type TokenListener = (tokens: { access_token?: string; expiry_date?: number }) => unknown;
const m = vi.hoisted(() => ({
  readTokens: vi.fn(),
  saveToken: vi.fn(),
  tokenListeners: [] as TokenListener[],
}));
// Google's client is the external part: it hands Motion each refreshed token.
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials() {}
        on(event: string, listener: TokenListener) {
          if (event === "tokens") m.tokenListeners.push(listener);
          return this;
        }
      },
    },
    gmail: () => ({}),
    calendar: () => ({}),
  },
}));
vi.mock("@/lib/google-account-tokens", () => ({
  readGoogleAccountTokens: m.readTokens,
  writeGoogleAccessToken: m.saveToken,
  invalidateGoogleAccountTokens: vi.fn(),
}));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId: async () => "user-arturo" }));
import { getCalendarClient } from "@/lib/google-calendar";
import { getGmailClient } from "@/lib/google-gmail";

const refreshed = { access_token: "access-b", expiry_date: 2_000_000_000_000 };
const dbDown = "Connection terminated unexpectedly";

beforeEach(() => {
  vi.clearAllMocks();
  m.tokenListeners.length = 0;
  // Good for another hour, so nothing refreshes up front.
  m.readTokens.mockResolvedValue({
    access_token: "access-a",
    refresh_token: "refresh-a",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  });
  m.saveToken.mockRejectedValue(new Error(dbDown));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("a refreshed Google token that can't be saved", () => {
  it("Gmail logs what went wrong instead of leaving a rejection nobody handles", async () => {
    await getGmailClient();
    const [keepToken] = m.tokenListeners;

    await expect(Promise.resolve(keepToken(refreshed))).resolves.toBeUndefined();
    expect(m.saveToken).toHaveBeenCalledWith("user-arturo", "access-b", 2_000_000_000);
    expect(console.warn).toHaveBeenCalledWith("[gmail] couldn't keep a refreshed access token:", {
      message: dbDown,
    });
  });

  it("Calendar logs what went wrong, not the error itself", async () => {
    await getCalendarClient();
    const [keepToken] = m.tokenListeners;

    await expect(Promise.resolve(keepToken(refreshed))).resolves.toBeUndefined();
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(console.error).toHaveBeenCalledWith("[google-calendar] Failed to persist refreshed token:", {
      message: dbDown,
    });
  });
});
