import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ user: "labels-a", create: vi.fn(), list: vi.fn() }));
vi.mock("googleapis", () => {
  class OAuth2 { setCredentials() {} on() {} }
  return {
    google: {
      auth: { OAuth2 },
      gmail: () => ({ users: { labels: { create: m.create, list: m.list } } }),
    },
  };
});
vi.mock("../acting-user", () => ({ requireActingUserId: async () => m.user }));
vi.mock("../google-account-tokens", () => ({
  invalidateGoogleAccountTokens: vi.fn(),
  readGoogleAccountTokens: async () => ({ access_token: "fixture", refresh_token: "fixture", expires_at: 9999999999 }),
  writeGoogleAccessToken: vi.fn(),
}));
vi.mock("../db", () => ({ query: vi.fn() }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
import {
  createLabel,
  GmailLabelExistsError,
  GmailLabelNameRefusedError,
  listLabels,
} from "../google-gmail";

const inbox = { id: "INBOX", name: "INBOX", type: "system" };
const grants = { id: "Label_9", name: "Grants", type: "user" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  m.user = "labels-a";
  m.list.mockResolvedValue({ data: { labels: [inbox] } });
  m.create.mockResolvedValue({ data: grants });
});

afterEach(() => vi.restoreAllMocks());

describe("creating a Gmail label", () => {
  it("makes a label that shows in Gmail's list and on its messages, and answers with it", async () => {
    expect(await createLabel("Grants")).toEqual({ id: "Label_9", name: "Grants", type: "user" });
    expect(m.create).toHaveBeenCalledExactlyOnceWith({
      userId: "me",
      requestBody: { name: "Grants", labelListVisibility: "labelShow", messageListVisibility: "show" },
    });
  });

  it("answers with the name Gmail gave the label, or the one asked for when Gmail names none", async () => {
    m.create.mockResolvedValue({ data: { id: "Label_9", name: "Grants/2026" } });
    expect(await createLabel("grants/2026")).toEqual({ id: "Label_9", name: "Grants/2026", type: "user" });

    m.create.mockResolvedValue({ data: { id: "Label_9" } });
    expect(await createLabel("Grants")).toEqual({ id: "Label_9", name: "Grants", type: "user" });
  });

  it("makes the next list of labels include it, for that mailbox only", async () => {
    m.user = "labels-a";
    await listLabels();
    m.user = "labels-b";
    await listLabels();
    expect(m.list).toHaveBeenCalledTimes(2);

    m.user = "labels-a";
    await createLabel("Grants");
    m.list.mockResolvedValue({ data: { labels: [inbox, grants] } });

    expect((await listLabels()).map((label) => label.name)).toEqual(["INBOX", "Grants"]);
    expect(m.list).toHaveBeenCalledTimes(3);
    // The other mailbox's list was not touched.
    m.user = "labels-b";
    expect((await listLabels()).map((label) => label.name)).toEqual(["INBOX"]);
    expect(m.list).toHaveBeenCalledTimes(3);
  });

  it("tells a name Gmail already has apart from every other failure", async () => {
    m.create.mockRejectedValue(Object.assign(new Error("Label name exists or conflicts"), { code: 409 }));
    await expect(createLabel("Clients")).rejects.toBeInstanceOf(GmailLabelExistsError);

    // The same conflict as the Google client reports it when it keeps the status on the response.
    m.create.mockRejectedValue(Object.assign(new Error("Label name exists or conflicts"), { response: { status: 409 } }));
    await expect(createLabel("Clients")).rejects.toBeInstanceOf(GmailLabelExistsError);
  });

  // Gmail keeps some names for itself (Trash, Spam, Sent) and refuses them.
  it("tells a name Gmail won't take apart from every other failure", async () => {
    m.create.mockRejectedValue(Object.assign(new Error("Invalid label name"), { code: 400 }));
    await expect(createLabel("Trash")).rejects.toBeInstanceOf(GmailLabelNameRefusedError);

    m.create.mockRejectedValue(Object.assign(new Error("Invalid label name"), { response: { status: 400 } }));
    await expect(createLabel("Spam")).rejects.toBeInstanceOf(GmailLabelNameRefusedError);
  });

  it("reads the list again after a conflict, since the folder it names may be missing from a stale one", async () => {
    m.user = "labels-conflict";
    await listLabels();
    expect(m.list).toHaveBeenCalledTimes(1);

    m.create.mockRejectedValue(Object.assign(new Error("Label name exists or conflicts"), { code: 409 }));
    await expect(createLabel("Grants")).rejects.toBeInstanceOf(GmailLabelExistsError);
    m.list.mockResolvedValue({ data: { labels: [inbox, grants] } });

    expect((await listLabels()).map((label) => label.name)).toEqual(["INBOX", "Grants"]);
    expect(m.list).toHaveBeenCalledTimes(2);
  });

  it("leaves a missing scope as Google reported it, and keeps the old list", async () => {
    m.user = "labels-scope";
    await listLabels();
    m.create.mockRejectedValue(Object.assign(new Error("Request had insufficient authentication scopes."), { code: 403 }));

    const failure = await createLabel("Grants").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(GmailLabelExistsError);
    expect((failure as Error).message).toMatch(/insufficient authentication scopes/i);
    await listLabels();
    expect(m.list).toHaveBeenCalledTimes(1);
  });

  it("goes through Gmail's rate limit like every other request", async () => {
    m.user = "labels-rate-limited";
    m.create.mockRejectedValue({ response: { status: 429 } });

    await expect(createLabel("Grants")).rejects.toMatchObject({ code: "GMAIL_QUOTA_EXCEEDED" });
  });

  it("doesn't pass off an answer without an id as a folder", async () => {
    m.create.mockResolvedValue({ data: { name: "Grants" } });

    await expect(createLabel("Grants")).rejects.toThrow(/did not return/i);
  });
});
