import { format } from "node:util";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failedTokenRefresh } from "./fixtures/google-refresh-error";

const m = vi.hoisted(() => ({ folder: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: async () => null }));
vi.mock("@/lib/google-gmail", () => ({
  refreshGmailMailbox: vi.fn(), listMessagesByFolder: m.folder,
  listMessagesByLabel: vi.fn(), getMailboxHistoryId: vi.fn(),
  getLatestThreadSummary: vi.fn(), listDraftsPage: vi.fn(), sendEmail: m.send,
}));
vi.mock("@/lib/email-snoozes", () => ({
  listActiveEmailSnoozes: async () => [], listDueEmailSnoozes: async () => [],
}));
vi.mock("@/lib/email-contacts", () => ({ rememberEmailRecipients: vi.fn() }));
vi.mock("@/lib/email-crm", () => ({ recordSentInCrm: vi.fn() }));
vi.mock("@/lib/email-forward-parts", () => ({
  ForwardTooLargeError: class extends Error {}, withForwardedAttachments: async () => [],
}));
import { GET, POST } from "@/app/api/email/route";

const TOKEN = "1//refresh-token-that-must-stay-out-of-logs";
/** Each console.error line as the server log shows it. */
const logged = () => vi.mocked(console.error).mock.calls.map((args) => format(...args));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("/api/email when Google can't refresh the user's sign-in", () => {
  it("logs a failed inbox read by what went wrong, without the refresh token", async () => {
    m.folder.mockRejectedValue(failedTokenRefresh(TOKEN));

    const response = await GET(new NextRequest("http://localhost/api/email?folder=inbox"));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "backendError" });
    expect(logged()).toEqual([expect.stringContaining("backendError")]);
    expect(logged().join("\n")).not.toContain(TOKEN);
  });

  it("logs a failed send by what went wrong, without the refresh token", async () => {
    m.send.mockRejectedValue(failedTokenRefresh(TOKEN));

    const response = await POST(
      new NextRequest("http://localhost/api/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "lena@harbor.org", subject: "Thursday", body: "Still on?" }),
      }),
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "backendError" });
    expect(logged()).toEqual([expect.stringContaining("backendError")]);
    expect(logged().join("\n")).not.toContain(TOKEN);
  });
});
