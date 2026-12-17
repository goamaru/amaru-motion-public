import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GmailQuotaError } from "@/lib/gmail-quota";

const m = vi.hoisted(() => ({ auth: vi.fn(), changes: vi.fn(), arrivals: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: m.auth }));
vi.mock("@/lib/google-gmail", () => ({ hasMailboxChanges: m.changes, hasInboxArrivals: m.arrivals }));
import { GET } from "@/app/api/email/changes/route";

const check = (query: string) => GET(new NextRequest(`http://localhost/api/email/changes${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue(null);
  // A draft was saved since the list loaded, but no new mail arrived.
  m.changes.mockResolvedValue(true);
  m.arrivals.mockResolvedValue(false);
});

describe("new-mail check", () => {
  it("answers the five-second check from new inbox mail alone", async () => {
    const response = await check("?historyId=123&scope=arrivals");

    expect(await response.json()).toEqual({ changed: false });
    expect(m.arrivals).toHaveBeenCalledWith("123");
    // One Gmail request per check, however often the screen asks.
    expect(m.changes).not.toHaveBeenCalled();
  });

  it("keeps the full check for every other caller", async () => {
    expect(await (await check("?historyId=123")).json()).toEqual({ changed: true });
    expect(m.arrivals).not.toHaveBeenCalled();
  });

  it("passes a Gmail pause on to the browser, which then waits it out", async () => {
    m.arrivals.mockRejectedValue(new GmailQuotaError(90));

    const response = await check("?historyId=123&scope=arrivals");

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("90");
  });
});
