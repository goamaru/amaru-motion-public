import { beforeEach, describe, expect, it, vi } from "vitest";
const { labelsGet, threadsList, query } = vi.hoisted(() => ({ labelsGet: vi.fn(), threadsList: vi.fn(), query: vi.fn() }));
vi.mock("googleapis", () => {
  class OAuth2 { setCredentials() {} on() {} }
  return { google: { auth: { OAuth2 }, gmail: () => ({ users: { labels: { get: labelsGet }, threads: { list: threadsList } } }) } };
});
vi.mock("../db", () => ({ query }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
vi.mock("../acting-user", () => ({ requireActingUserId: vi.fn().mockResolvedValue("unread-test") }));
import { getUnreadCounts, invalidateGmailTokenCache } from "../google-gmail";

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue([{ access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600 }]);
  invalidateGmailTokenCache();
});

describe("unread category counts", () => {
  it("counts unread inbox conversations in a category, excluding archived mail", async () => {
    labelsGet.mockResolvedValue({ data: { threadsUnread: 12 } });
    threadsList.mockResolvedValue({ data: { threads: [{ id: "a" }, { id: "b" }], resultSizeEstimate: 73 } });
    expect(await getUnreadCounts(["INBOX", "CATEGORY_SOCIAL"])).toEqual({ INBOX: 12, CATEGORY_SOCIAL: 2 });
    expect(threadsList).toHaveBeenCalledWith({ userId: "me", labelIds: ["INBOX", "UNREAD", "CATEGORY_SOCIAL"], maxResults: 100 });
    expect(labelsGet).toHaveBeenCalledTimes(1);
  });
  it("caps a category with more results at the 99+ display threshold", async () => {
    threadsList.mockResolvedValue({ data: { threads: [], nextPageToken: "next", resultSizeEstimate: 1000 } });
    expect(await getUnreadCounts(["CATEGORY_PROMOTIONS"])).toEqual({ CATEGORY_PROMOTIONS: 100 });
    expect(threadsList).toHaveBeenCalledTimes(1);
  });
  it("omits failed counts so a transient error cannot zero a badge", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    threadsList.mockRejectedValue(new Error("Temporary failure"));
    expect(await getUnreadCounts(["CATEGORY_SOCIAL"])).toEqual({});
    warning.mockRestore();
  });
  it("returns zero for an empty category", async () => {
    threadsList.mockResolvedValue({ data: {} });
    expect(await getUnreadCounts(["CATEGORY_UPDATES"])).toEqual({ CATEGORY_UPDATES: 0 });
  });
});
