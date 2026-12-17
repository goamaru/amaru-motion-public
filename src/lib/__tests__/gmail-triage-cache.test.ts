import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ user: "cache-a", get: vi.fn(), list: vi.fn(), trash: vi.fn(), profile: vi.fn(), history: vi.fn() }));
vi.mock("googleapis", () => {
  class OAuth2 { setCredentials() {} on() {} }
  return { google: { auth: { OAuth2 }, gmail: () => ({ users: { getProfile: m.profile,
    history: { list: m.history }, threads: { get: m.get, list: m.list, trash: m.trash } } }) } };
});
vi.mock("../acting-user", () => ({ requireActingUserId: async () => m.user }));
vi.mock("../google-account-tokens", () => ({ invalidateGoogleAccountTokens: vi.fn(), readGoogleAccountTokens: async () => ({ access_token: "fixture", refresh_token: "fixture", expires_at: 9999999999 }), writeGoogleAccessToken: vi.fn() }));
vi.mock("../db", () => ({ query: vi.fn() }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
import { getMailboxHistoryId, getThread, hasInboxArrivals, hasMailboxChanges, listInboxMessages, listMessagesByFolder, refreshGmailMailbox, refreshGmailThread, trashThread } from "../google-gmail";
beforeEach(() => {
  vi.clearAllMocks();
  m.list.mockResolvedValue({ data: { threads: [{ id: "t1" }, { id: "t2" }, { id: "t3" }] } });
  m.get.mockImplementation(async ({ id }: { id: string }) => ({ data: { messages: [{ id: `m-${id}`, threadId: id, internalDate: "1", labelIds: ["INBOX"], payload: { headers: [] } }] } }));
  m.trash.mockResolvedValue({ data: {} });
  m.profile.mockResolvedValue({ data: { historyId: "123" } });
});
describe("Gmail triage request costs", () => {
  it("refreshes warm lists and thread metadata only for the current mailbox", async () => {
    m.user = "force-refresh-a";
    await listMessagesByFolder("inbox", 20);
    m.user = "force-refresh-b";
    await listMessagesByFolder("inbox", 20);
    m.user = "force-refresh-a";
    m.list.mockResolvedValue({ data: { threads: [{ id: "new" }, { id: "t1" }] } });
    await refreshGmailMailbox();
    const fresh = await listMessagesByFolder("inbox", 20);
    expect(fresh.messages.map(message => message.id)).toEqual(["m-new", "m-t1"]);
    expect(m.get).toHaveBeenCalledTimes(8);
    m.user = "force-refresh-b";
    expect((await listMessagesByFolder("inbox", 20)).messages).toHaveLength(3);
    expect(m.get).toHaveBeenCalledTimes(8);
    expect(m.list).toHaveBeenCalledTimes(3);
  });
  it("deleting one conversation keeps the other conversation and mailbox caches warm", async () => {
    m.user = "cache-a"; await listInboxMessages(20);
    m.user = "cache-b"; await listInboxMessages(20);
    expect(m.get).toHaveBeenCalledTimes(6);
    m.user = "cache-a"; await trashThread("t1");
    m.profile.mockResolvedValue({ data: { historyId: "124" } });
    m.history.mockResolvedValue({ data: { history: [{ messagesDeleted: [{ message: { id: "m-t1", threadId: "t1" } }] }] } });
    m.list.mockResolvedValue({ data: { threads: [{ id: "t2" }, { id: "t3" }] } });
    await listInboxMessages(20);
    m.user = "cache-b"; await listInboxMessages(20);
    expect(m.get).toHaveBeenCalledTimes(6); // Previously every deletion evicted all six.
    expect(m.list).toHaveBeenCalledTimes(3);
  });
  // After a send the open conversation is read fresh, sometimes several times;
  // each must cost Gmail that one thread, not the mailbox's lists again.
  it("reads one conversation fresh and leaves the mailbox's lists warm", async () => {
    m.user = "fresh-thread";
    await listMessagesByFolder("inbox", 20);
    await getThread("t1");
    expect(m.list).toHaveBeenCalledTimes(1);
    const reads = m.get.mock.calls.length;

    await refreshGmailThread("t1");
    await getThread("t1");
    await listMessagesByFolder("inbox", 20);

    expect(m.get).toHaveBeenCalledTimes(reads + 1);
    expect(m.list).toHaveBeenCalledTimes(1);
  });
  it("keeps a cached list paired with its original history cursor", async () => {
    m.user = "cursor-cache";
    m.profile.mockResolvedValueOnce({ data: { historyId: "200" } });
    expect((await listMessagesByFolder("inbox", 20)).historyId).toBe("200");
    m.profile.mockResolvedValue({ data: { historyId: "300" } });
    expect((await listMessagesByFolder("inbox", 20)).historyId).toBe("200");
    expect(m.profile).toHaveBeenCalledTimes(1);
  });
  it("unchanged mail needs only a bounded history check, with expired history triggering refresh", async () => {
    m.user = "history";
    m.profile.mockResolvedValue({ data: { historyId: "123" } });
    expect(await getMailboxHistoryId()).toBe("123");
    m.history.mockResolvedValueOnce({ data: { history: [] } });
    expect(await hasMailboxChanges("123")).toBe(false);
    m.history.mockResolvedValueOnce({ data: { history: [{ id: "124" }], nextPageToken: "next" } });
    expect(await hasMailboxChanges("123")).toBe(true);
    m.history.mockRejectedValueOnce({ code: 404 });
    expect(await hasMailboxChanges("expired")).toBe(true);
    m.history.mockRejectedValueOnce({ code: 500 });
    await expect(hasMailboxChanges("123")).rejects.toEqual({ code: 500 });
    expect(m.list).not.toHaveBeenCalled();
    expect(m.get).not.toHaveBeenCalled();
  });
  // Motion's own draft saves, reads and archives are mailbox history too. The
  // five-second check must ask Gmail about new inbox mail only, or every draft
  // save would reload the whole list.
  it("asks Gmail only about mail added to the inbox, in one bounded request", async () => {
    m.user = "arrivals";
    m.history.mockResolvedValueOnce({ data: { history: [] } });
    expect(await hasInboxArrivals("123")).toBe(false);
    expect(m.history).toHaveBeenCalledTimes(1);
    // Gmail doesn't say whether filters apply before a page is cut. A full page
    // keeps two draft saves from leaving an empty page with a "more" token.
    expect(m.history.mock.calls[0][0]).toMatchObject({
      userId: "me", startHistoryId: "123", labelId: "INBOX", historyTypes: ["messageAdded"], maxResults: 500,
    });
    m.history.mockResolvedValueOnce({ data: { history: [{ id: "124" }] } });
    expect(await hasInboxArrivals("123")).toBe(true);
    // More than a full page of history: reload rather than risk hiding mail.
    m.history.mockResolvedValueOnce({ data: { nextPageToken: "next" } });
    expect(await hasInboxArrivals("123")).toBe(true);
    m.history.mockRejectedValueOnce({ code: 404 });
    expect(await hasInboxArrivals("expired")).toBe(true);
    m.history.mockRejectedValueOnce({ code: 500 });
    await expect(hasInboxArrivals("123")).rejects.toEqual({ code: 500 });
    expect(m.list).not.toHaveBeenCalled();
    expect(m.get).not.toHaveBeenCalled();
  });
});

it("invalidates changed thread metadata before advancing its cache cursor", async () => {
  m.user = "external-change";
  await listMessagesByFolder("inbox", 19);
  expect(m.get).toHaveBeenCalledTimes(3);
  m.profile.mockResolvedValue({ data: { historyId: "124" } });
  m.history.mockResolvedValue({ data: { history: [{ labelsAdded: [{ message: { id: "m-t2", threadId: "t2" } }] }] } });
  // Another list scope triggers a fresh snapshot while metadata is still cached.
  await listMessagesByFolder("inbox", 20);
  expect(m.get).toHaveBeenCalledTimes(4);
  expect(m.get.mock.calls.at(-1)?.[0].id).toBe("t2");
});
