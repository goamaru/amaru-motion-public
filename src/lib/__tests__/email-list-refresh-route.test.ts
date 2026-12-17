import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ auth: vi.fn(), refresh: vi.fn(), folder: vi.fn(), label: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: m.auth }));
vi.mock("@/lib/google-gmail", () => ({
  refreshGmailMailbox: m.refresh, listMessagesByFolder: m.folder,
  listMessagesByLabel: m.label, getMailboxHistoryId: vi.fn(),
  getLatestThreadSummary: vi.fn(), listDraftsPage: vi.fn(), sendEmail: vi.fn(),
}));
vi.mock("@/lib/email-snoozes", () => ({
  listActiveEmailSnoozes: async () => [], listDueEmailSnoozes: async () => [],
}));
vi.mock("@/lib/email-contacts", () => ({ rememberEmailRecipients: vi.fn() }));
vi.mock("@/lib/email-forward-parts", () => ({
  ForwardTooLargeError: class extends Error {}, withForwardedAttachments: vi.fn(),
}));
import { GET } from "@/app/api/email/route";
const request = (query: string) => new NextRequest(`http://localhost/api/email?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue(null);
  m.refresh.mockResolvedValue(undefined);
  m.folder.mockResolvedValue({ messages: [], historyId: "100" });
  m.label.mockResolvedValue({ messages: [], historyId: "100" });
});

describe("fresh inbox snapshots", () => {
  it("requires authentication before invalidating mailbox data", async () => {
    m.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await GET(request("folder=inbox&refresh=1"))).status).toBe(401);
    expect(m.refresh).not.toHaveBeenCalled();
    expect(m.folder).not.toHaveBeenCalled();
  });

  it("invalidates before reading and disables HTTP caching", async () => {
    const response = await GET(request("folder=inbox&category=primary&refresh=1"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(m.refresh.mock.invocationCallOrder[0]).toBeLessThan(m.folder.mock.invocationCallOrder[0]);
    expect(m.folder).toHaveBeenCalledWith("inbox", 20, undefined, "primary", undefined);
    expect(await response.json()).toMatchObject({ historyId: "100", messages: [] });
  });

  it("also refreshes a selected custom folder", async () => {
    await GET(request("labelId=Label_work&refresh=1"));
    expect(m.refresh).toHaveBeenCalledOnce();
    expect(m.label).toHaveBeenCalledWith("Label_work", 20, undefined, undefined);
  });

  it.each(["folder=inbox", "folder=inbox&refresh=1&pageToken=older"])("retains caching for ordinary reads and pagination: %s", async (query) => {
    expect((await GET(request(query))).status).toBe(200);
    expect(m.refresh).not.toHaveBeenCalled();
  });
});

describe("conversations the screen already holds", () => {
  it("passes them on, leaving out anything that isn't a thread and historyId", async () => {
    await GET(request("folder=inbox&known=t1%3A11%2Cnot-a-pair%2Ct2%3Aabc%2Ct3%3A31"));
    expect(m.folder).toHaveBeenCalledWith("inbox", 20, undefined, undefined, undefined, new Map([["t1", "11"], ["t3", "31"]]));
  });

  it("passes them on for a custom folder too", async () => {
    await GET(request("labelId=Label_work&known=t1%3A11"));
    expect(m.label).toHaveBeenCalledWith("Label_work", 20, undefined, undefined, new Map([["t1", "11"]]));
  });
});
