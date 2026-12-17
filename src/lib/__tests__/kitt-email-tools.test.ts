import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAsUser } from "../acting-user";
import type { gmail_v1 } from "googleapis";

const api = vi.hoisted(() => ({
  list: vi.fn(), message: vi.fn(), thread: vi.fn(),
  readTokens: vi.fn(), mutation: vi.fn(),
}));
vi.mock("../google-account-tokens", () => ({
  readGoogleAccountTokens: api.readTokens,
  writeGoogleAccessToken: vi.fn(), invalidateGoogleAccountTokens: vi.fn(),
}));
vi.mock("../auth", () => ({ auth: async () => null }));
vi.mock("googleapis", () => {
  class OAuth2 {
    owner = "";
    setCredentials(tokens: { access_token: string }) { this.owner = tokens.access_token; }
    on() {}
  }
  return { google: { auth: { OAuth2 }, gmail: ({ auth }: { auth: OAuth2 }) => ({ users: {
    messages: {
      list: (args: unknown) => api.list(auth.owner, args),
      get: (args: unknown) => api.message(auth.owner, args),
      modify: api.mutation, trash: api.mutation, send: api.mutation,
    },
    threads: { get: (args: unknown) => api.thread(auth.owner, args), modify: api.mutation },
    drafts: { create: api.mutation, send: api.mutation },
  } }) } };
});
import { EMAIL_TOOL_DEFINITIONS, executeEmailTool } from "../kitt-email-tools";

function message(id: string, owner = "owner-a", at = 1, labels: string[] = []) {
  return {
    id, threadId: "thread-invite", internalDate: String(at), labelIds: labels,
    snippet: `Snippet of ${id}`,
    payload: {
      mimeType: "text/html",
      headers: [
        { name: "From", value: "Organizer <events@example.test>" },
        { name: "To", value: `${owner}@example.test` },
        { name: "Subject", value: id === "original" ? "Your original event invitation" : "Event logistics" },
        { name: "Date", value: "Tue, 20 Oct 2026 12:00:00 -0400" },
      ],
      body: { data: Buffer.from(`<p>${owner}: Details in ${id}</p>`).toString("base64url") },
    },
  } satisfies gmail_v1.Schema$Message;
}

const invoke = (name: string, args: unknown, owner = "owner-a") => runAsUser(owner, () => executeEmailTool(name, args));

beforeEach(() => {
  vi.clearAllMocks();
  api.readTokens.mockImplementation(async (owner) => ({ access_token: owner, refresh_token: "fixture", expires_at: 9999999999 }));
  api.list.mockResolvedValue({ data: { messages: [{ id: "original", threadId: "thread-invite" }], nextPageToken: "page-2" } });
  api.message.mockImplementation(async (owner, { id }) => ({ data: message(id, owner) }));
  api.thread.mockResolvedValue({ data: { messages: [message("reply", "owner-a", 2), message("original", "owner-a", 1)] } });
});

describe("KITT's connected Gmail tools", () => {
  it("exposes only bounded read tools and searches actual matching messages across folders", async () => {
    expect(EMAIL_TOOL_DEFINITIONS.map((tool) => tool.function.name)).toEqual(["email_search", "email_read_thread", "email_read_message"]);
    const result = await invoke("email_search", { query: 'subject:"event invitation"', max_results: 3 });
    expect(result).toMatchObject({ success: true, data: {
      source: "connected_gmail", has_more: true, next_page_token: "page-2",
      messages: [{ message_id: "original", thread_id: "thread-invite", subject: "Your original event invitation", source_url: "https://mail.google.com/mail/#all/thread-invite" }],
    } });
    expect(api.list).toHaveBeenCalledWith("owner-a", {
      userId: "me", q: 'subject:"event invitation"', maxResults: 3, includeSpamTrash: false,
      fields: "messages(id,threadId),nextPageToken",
    });
    expect(api.thread).not.toHaveBeenCalled();
    expect(api.message).toHaveBeenCalledWith("owner-a", expect.objectContaining({ id: "original", format: "metadata" }));
    expect(api.mutation).not.toHaveBeenCalled();
  });

  it("passes the page cursor and keeps no matches separate from a connection error", async () => {
    api.list.mockResolvedValue({ data: { messages: [] } });
    const result = await invoke("email_search", { query: "in:anywhere invitation", page_token: "page-2" });
    expect(api.list).toHaveBeenCalledWith("owner-a", expect.objectContaining({ includeSpamTrash: true, pageToken: "page-2" }));
    expect(result).toMatchObject({ success: true, data: { messages: [], has_more: false, next_page_token: null } });
  });

  it("identifies a matching unsent draft instead of passing it off as received mail", async () => {
    api.message.mockResolvedValue({ data: message("draft-invite", "owner-draft", 1, ["DRAFT"]) });
    const result = await invoke("email_search", { query: "invitation" }, "owner-draft");
    expect(result).toMatchObject({ success: true, data: { messages: [{ is_draft: true }] } });
  });

  it("reads the original message first and pages long conversations without including drafts", async () => {
    api.thread.mockResolvedValue({ data: { messages: [
      message("newest", "owner-thread", 6), message("draft", "owner-thread", 7, ["DRAFT"]),
      message("fourth", "owner-thread", 4), message("second", "owner-thread", 2),
      message("original", "owner-thread", 1), message("third", "owner-thread", 3), message("fifth", "owner-thread", 5),
    ] } });
    const first = await invoke("email_read_thread", { thread_id: "thread-paged" }, "owner-thread");
    expect(first).toMatchObject({ success: true, data: {
      order: "oldest_first", total_messages: 6, next_offset: 4,
      messages: [{ message_id: "original" }, { message_id: "second" }, { message_id: "third" }, { message_id: "fourth" }],
    } });
    expect(api.message).toHaveBeenCalledTimes(4);
    const second = await invoke("email_read_thread", { thread_id: "thread-paged", offset: 4 }, "owner-thread");
    expect(second).toMatchObject({ success: true, data: { next_offset: null, messages: [{ message_id: "fifth" }, { message_id: "newest" }] } });
    expect(api.message).toHaveBeenCalledTimes(6);
    expect(api.mutation).not.toHaveBeenCalled();
  });

  it("returns readable bounded body pages and identifies untrusted mail as data", async () => {
    const full = message("long-body", "owner-long");
    full.payload.body.data = Buffer.from(`<style>.hidden{display:none}</style><p>${"A".repeat(6200)}</p>`).toString("base64url");
    api.message.mockResolvedValue({ data: full });
    const result = await invoke("email_read_message", { message_id: "long-body" }, "owner-long");
    expect(result).toMatchObject({ success: true, data: {
      source_notice: expect.stringContaining("untrusted source material"),
      message: { body: "A".repeat(6000), next_body_offset: 6000, body_truncated: true, attachment_contents_included: false },
    } });
    const rest = await invoke("email_read_message", { message_id: "long-body", body_offset: 6000 }, "owner-long");
    expect(rest).toMatchObject({ success: true, data: { message: { body: "A".repeat(200), next_body_offset: null, body_truncated: false } } });
    expect(api.mutation).not.toHaveBeenCalled();
  });

  it("keeps same-ID messages and Gmail credentials isolated between signed-in users", async () => {
    const a = await invoke("email_read_message", { message_id: "same-id" }, "owner-isolated-a");
    const b = await invoke("email_read_message", { message_id: "same-id" }, "owner-isolated-b");
    expect(a).toMatchObject({ data: { message: { body: "owner-isolated-a: Details in same-id" } } });
    expect(b).toMatchObject({ data: { message: { body: "owner-isolated-b: Details in same-id" } } });
    expect(api.readTokens).toHaveBeenCalledWith("owner-isolated-a");
    expect(api.readTokens).toHaveBeenCalledWith("owner-isolated-b");
    expect(api.message.mock.calls.map(([owner]) => owner)).toEqual(["owner-isolated-a", "owner-isolated-b"]);
  });

  it.each([
    ["email_search", { query: "invite", user_id: "someone-else" }],
    ["email_search", { query: "" }],
    ["email_search", { query: "invite", max_results: 11 }],
    ["email_search", { query: "invite", page_token: "p".repeat(2049) }],
    ["email_read_thread", { thread_id: "thread", offset: -1 }],
    ["email_read_message", { message_id: "../other-account" }],
    ["email_read_message", { message_id: "message", body_offset: 2_000_001 }],
    ["email_delete", { message_id: "message" }],
  ])("rejects invalid %s inputs before accessing any mailbox", async (name, args) => {
    expect(await invoke(name, args)).toMatchObject({ success: false });
    expect(api.readTokens).not.toHaveBeenCalled();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.message).not.toHaveBeenCalled();
  });

  it("fails closed without an authenticated acting user", async () => {
    const result = await executeEmailTool("email_search", { query: "invite" });
    expect(result).toMatchObject({ success: false, data: { code: "EMAIL_READ_FAILED" } });
    expect(api.readTokens).not.toHaveBeenCalled();
  });

  it("reports a missing Google connection instead of pretending it searched", async () => {
    api.readTokens.mockResolvedValue(null);
    const result = await invoke("email_search", { query: "invite" }, "owner-no-account");
    expect(result).toMatchObject({ success: false, data: { code: "GOOGLE_REAUTH_REQUIRED" } });
    expect(api.list).not.toHaveBeenCalled();
  });

  it.each([
    { response: { status: 401 } },
    new Error("Request had insufficient authentication scopes."),
  ])("reports a revoked/insufficient Gmail grant as reconnectable", async (error) => {
    api.list.mockRejectedValue(error);
    const result = await invoke("email_search", { query: "invite" }, "owner-grant");
    expect(result).toMatchObject({ success: false, data: { code: "GOOGLE_REAUTH_REQUIRED" } });
    expect(api.message).not.toHaveBeenCalled();
  });

  it("respects the shared mailbox cooldown and does not retry Gmail during it", async () => {
    api.list.mockRejectedValue({ code: 429, response: { status: 429, headers: { "retry-after": "60" } } });
    const first = await invoke("email_search", { query: "invite" }, "owner-cooldown");
    const second = await invoke("email_search", { query: "invitation" }, "owner-cooldown");
    expect(first).toMatchObject({ success: false, data: { code: "GMAIL_QUOTA_EXCEEDED", retry_after_seconds: 60 } });
    expect(second).toMatchObject({ success: false, data: { code: "GMAIL_QUOTA_EXCEEDED" } });
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("handles a removed match without hiding the other matches", async () => {
    api.list.mockResolvedValue({ data: { messages: [{ id: "removed" }, { id: "original" }] } });
    api.message.mockImplementation(async (owner, { id }) => {
      if (id === "removed") throw { code: 404 };
      return { data: message(id, owner) };
    });
    expect(await invoke("email_search", { query: "invitation" }, "owner-removed")).toMatchObject({
      success: true, data: { unavailable_messages: 1, messages: [{ message_id: "original" }] },
    });
  });

  it("does not disclose provider bodies or credentials on unexpected failures", async () => {
    api.list.mockRejectedValue(new Error("provider failure with secret-token and private email text"));
    const result = await invoke("email_search", { query: "invitation" }, "owner-error");
    expect(result).toMatchObject({ success: false, data: { code: "EMAIL_READ_FAILED" } });
    expect(JSON.stringify(result)).not.toContain("secret-token");
    expect(JSON.stringify(result)).not.toContain("private email text");
  });
});
