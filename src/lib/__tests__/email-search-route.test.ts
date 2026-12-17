import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  auth: vi.fn(), folder: vi.fn(), label: vi.fn(), find: vi.fn(),
  tokens: vi.fn(), other: vi.fn(), saved: vi.fn(),
}));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: m.auth }));
vi.mock("@/lib/google-gmail", () => ({
  refreshGmailMailbox: vi.fn(), listMessagesByFolder: m.folder,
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
// The database lookup is the slow, external part; the query building stays real.
vi.mock("@/lib/crm/store/search-people", () => ({ findSearchCandidates: m.find }));
// So are Google's People API and the stored sign-in; Motion's use of them stays real.
vi.mock("googleapis", () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} on() { return this; } } },
    people: () => ({ otherContacts: { search: m.other }, people: { searchContacts: m.saved } }),
  },
}));
vi.mock("@/lib/google-account-tokens", () => ({
  readGoogleAccountTokens: m.tokens, writeGoogleAccessToken: vi.fn(),
}));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId: async () => "user-arturo" }));
import { GET } from "@/app/api/email/route";

const request = (query: string) => new NextRequest(`http://localhost/api/email?${query}`);
const robert = { name: "Robert O'Hale", emails: ["rob@rkf.com"], matched: ["ohal"] };
const withRobert =
  "(ohal) OR {from:rob@rkf.com to:rob@rkf.com cc:rob@rkf.com bcc:rob@rkf.com}";

const OTHER_CONTACTS = "https://www.googleapis.com/auth/contacts.other.readonly";
const SAVED_CONTACTS = "https://www.googleapis.com/auth/contacts.readonly";
/** The stored sign-in: as everyone has it until they reconnect, or with contacts allowed. */
const signIn = (...scopes: string[]) => ({
  access_token: "access-a", refresh_token: "refresh-a", expires_at: 2_000_000_000,
  scope: ["openid", "https://www.googleapis.com/auth/gmail.modify", ...scopes].join(" "),
});
/** Nicole O'Hale as the People API returns her from other contacts. */
const nicole = {
  resourceName: "otherContacts/c5",
  etag: "%EgUBAi43PRoEAQIFByIMR0xCc0ZqT1lOSjg9",
  names: [{
    metadata: { primary: true, source: { type: "OTHER_CONTACT", id: "c5" } },
    displayName: "Nicole O'Hale", familyName: "O'Hale", givenName: "Nicole",
    displayNameLastFirst: "O'Hale, Nicole", unstructuredName: "Nicole O'Hale",
  }],
  emailAddresses: [{
    metadata: { primary: true, source: { type: "OTHER_CONTACT", id: "c5" } },
    value: "nicole.ohale@harbor.org",
  }],
};
/** Google answers each query; a warm-up and a miss come back without results. */
const answers = (byQuery: Record<string, object[]>) =>
  async ({ query }: { query: string }) =>
    ({ status: 200, data: byQuery[query] ? { results: byQuery[query].map((person) => ({ person })) } : {} });
const askedGoogle = () =>
  [...m.other.mock.calls, ...m.saved.mock.calls].map(([params]) => (params as { query: string }).query);

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue(null);
  m.folder.mockResolvedValue({ messages: [], historyId: "100" });
  m.label.mockResolvedValue({ messages: [], historyId: "100" });
  m.find.mockResolvedValue([]);
  m.tokens.mockResolvedValue(signIn());
  m.other.mockImplementation(answers({}));
  m.saved.mockImplementation(answers({}));
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("searching mail by part of someone's name", () => {
  it("also searches everything to or from the people whose names start with the words", async () => {
    m.find.mockResolvedValue([robert]);
    const response = await GET(request("folder=all&q=ohal"));
    expect(response.status).toBe(200);
    expect(m.find).toHaveBeenCalledWith(["ohal"]);
    expect(m.folder).toHaveBeenCalledWith("all", 20, withRobert, undefined, undefined);
    expect(await response.json()).toMatchObject({ searchPeople: ["Robert O'Hale"] });
  });

  it("covers every address of people who share a name, and names them once", async () => {
    m.find.mockResolvedValue([
      robert,
      { name: "Robert O'Hale", emails: ["robert.ohale@bayview.edu"], matched: ["ohal"] },
    ]);
    const response = await GET(request("folder=all&q=ohal"));
    expect(m.folder).toHaveBeenCalledWith(
      "all",
      20,
      "(ohal) OR {from:rob@rkf.com to:rob@rkf.com cc:rob@rkf.com bcc:rob@rkf.com " +
        "from:robert.ohale@bayview.edu to:robert.ohale@bayview.edu cc:robert.ohale@bayview.edu bcc:robert.ohale@bayview.edu}",
      undefined,
      undefined,
    );
    expect(await response.json()).toMatchObject({ searchPeople: ["Robert O'Hale"] });
  });

  it("asks about each typed word once and never about single letters", async () => {
    await GET(request(`folder=all&q=${encodeURIComponent("Rob O'Hale o rob")}`));
    expect(m.find).toHaveBeenCalledWith(["rob", "ohale"]);
  });

  it("searches exactly as typed when nobody matches", async () => {
    const response = await GET(request("folder=all&q=invoice"));
    expect(m.folder).toHaveBeenCalledWith("all", 20, "invoice", undefined, undefined);
    expect(await response.json()).toMatchObject({ searchPeople: [] });
  });

  it("leaves a search in Gmail's own syntax alone", async () => {
    await GET(request(`folder=all&q=${encodeURIComponent("has:attachment")}`));
    expect(m.find).not.toHaveBeenCalled();
    expect(m.folder).toHaveBeenCalledWith("all", 20, "has:attachment", undefined, undefined);
  });

  it("still searches, as typed, when the lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.find.mockRejectedValue(new Error("pool exhausted"));
    const response = await GET(request("folder=all&q=ohal"));
    expect(response.status).toBe(200);
    expect(m.folder).toHaveBeenCalledWith("all", 20, "ohal", undefined, undefined);
    expect(await response.json()).toMatchObject({ searchPeople: [] });
  });

  it("does not hold the search for a slow lookup", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    m.find.mockReturnValue(new Promise(() => {}));
    const pending = GET(request("folder=all&q=ohal"));
    await vi.advanceTimersByTimeAsync(1500);
    expect((await pending).status).toBe(200);
    expect(m.folder).toHaveBeenCalledWith("all", 20, "ohal", undefined, undefined);
  });

  it("widens a search inside a label the same way", async () => {
    m.find.mockResolvedValue([robert]);
    await GET(request("labelId=Label_work&q=ohal"));
    expect(m.label).toHaveBeenCalledWith("Label_work", 20, withRobert, undefined);
  });

  it("tells the page exactly what Gmail was asked", async () => {
    m.find.mockResolvedValue([robert]);
    expect(await (await GET(request("folder=all&q=ohal"))).json()).toMatchObject({ searchQuery: withRobert });
    m.find.mockResolvedValue([]);
    expect(await (await GET(request("folder=all&q=invoice"))).json()).toMatchObject({ searchQuery: "invoice" });
  });

  it("asks Gmail a later page's query exactly as sent, without looking anyone up", async () => {
    m.find.mockResolvedValue([robert]);
    const response = await GET(
      request(`folder=all&q=${encodeURIComponent(withRobert)}&exact=1&pageToken=page-2`),
    );
    expect(m.find).not.toHaveBeenCalled();
    expect(m.folder).toHaveBeenCalledWith("all", 20, withRobert, undefined, "page-2");
    expect(await response.json()).toMatchObject({ searchQuery: withRobert, searchPeople: [] });
  });

  it("keeps a search that went out as typed as typed on later pages", async () => {
    m.find.mockResolvedValue([robert]);
    await GET(request("folder=all&q=ohal&exact=1&pageToken=page-2"));
    expect(m.find).not.toHaveBeenCalled();
    expect(m.folder).toHaveBeenCalledWith("all", 20, "ohal", undefined, "page-2");
  });

  it("looks nobody up while browsing without a search", async () => {
    await GET(request("folder=inbox&category=primary"));
    expect(m.find).not.toHaveBeenCalled();
  });
});

describe("searching by part of a name alongside Gmail's filters", () => {
  const search = (typed: string) => GET(request(`folder=all&q=${encodeURIComponent(typed)}`));

  it.each(["has:attachment", "in:sent", "after:2026/01/01", "label:clients", "filename:pdf"])(
    "widens the words and keeps %s for everything found",
    async (filter) => {
      m.find.mockResolvedValue([robert]);
      const response = await search(`ohal ${filter}`);
      expect(m.find).toHaveBeenCalledWith(["ohal"]);
      expect(m.folder).toHaveBeenCalledWith("all", 20, `(${withRobert}) ${filter}`, undefined, undefined);
      expect(await response.json()).toMatchObject({
        searchQuery: `(${withRobert}) ${filter}`,
        searchPeople: ["Robert O'Hale"],
      });
    },
  );

  it.each(["from", "to", "cc"])("adds the people a name after %s: means to that field only", async (field) => {
    m.find.mockResolvedValue([robert]);
    const response = await search(`${field}:ohal`);
    expect(m.find).toHaveBeenCalledWith(["ohal"]);
    expect(m.folder).toHaveBeenCalledWith("all", 20, `{${field}:ohal ${field}:rob@rkf.com}`, undefined, undefined);
    expect(await response.json()).toMatchObject({ searchPeople: ["Robert O'Hale"] });
  });

  it("looks every name up at once and names each person found once", async () => {
    m.find.mockResolvedValue([robert, { name: "Chris Lee", emails: ["chris@lee.com"], matched: ["chris"] }]);
    const response = await search("ohal to:chris from:ohal");
    expect(m.find).toHaveBeenCalledTimes(1);
    expect(m.find).toHaveBeenCalledWith(["ohal", "chris"]);
    expect(m.folder).toHaveBeenCalledWith(
      "all",
      20,
      `(${withRobert}) {to:chris to:chris@lee.com} {from:ohal from:rob@rkf.com}`,
      undefined,
      undefined,
    );
    expect(await response.json()).toMatchObject({ searchPeople: ["Robert O'Hale", "Chris Lee"] });
  });

  it("keeps the search exactly as typed when nobody matches", async () => {
    const response = await search("invoice  has:attachment");
    expect(m.folder).toHaveBeenCalledWith("all", 20, "invoice  has:attachment", undefined, undefined);
    expect(await response.json()).toMatchObject({ searchQuery: "invoice  has:attachment", searchPeople: [] });
  });

  it("still searches, as typed, when the lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.find.mockRejectedValue(new Error("pool exhausted"));
    const response = await search("from:ohal has:attachment");
    expect(response.status).toBe(200);
    expect(m.folder).toHaveBeenCalledWith("all", 20, "from:ohal has:attachment", undefined, undefined);
  });

  it("does not hold the search for a slow lookup", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    m.find.mockReturnValue(new Promise(() => {}));
    const pending = search("ohal in:sent");
    await vi.advanceTimersByTimeAsync(1500);
    expect((await pending).status).toBe(200);
    expect(m.folder).toHaveBeenCalledWith("all", 20, "ohal in:sent", undefined, undefined);
  });

  it.each(["has:attachment is:unread", "from:me newer_than:7d", "from:rob@rkf.com"])(
    "looks nobody up when no word could name someone: %s",
    async (typed) => {
      await search(typed);
      expect(m.find).not.toHaveBeenCalled();
      expect(m.folder).toHaveBeenCalledWith("all", 20, typed, undefined, undefined);
    },
  );

  it.each([
    '"ohal" has:attachment',
    "ohal OR hale",
    "ohal -in:sent",
    "-from:ohal",
    "subject:(ohal resume)",
    "{from:ohal to:ohal}",
    "from: ohal",
  ])("sends quotes, groups, OR and negation exactly as typed: %s", async (typed) => {
    m.find.mockResolvedValue([robert]);
    await search(typed);
    expect(m.find).not.toHaveBeenCalled();
    expect(m.folder).toHaveBeenCalledWith("all", 20, typed, undefined, undefined);
  });

  it("asks Gmail a later page of such a search exactly as sent", async () => {
    m.find.mockResolvedValue([robert]);
    const asked = `(${withRobert}) has:attachment`;
    await GET(request(`folder=all&q=${encodeURIComponent(asked)}&exact=1&pageToken=page-2`));
    expect(m.find).not.toHaveBeenCalled();
    expect(m.folder).toHaveBeenCalledWith("all", 20, asked, undefined, "page-2");
  });

  it("adds Google contacts to a name typed after from:, too", async () => {
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS));
    m.find.mockResolvedValue([robert]);
    m.other.mockImplementation(answers({ ohal: [nicole] }));
    const response = await search("from:ohal");
    expect(m.folder).toHaveBeenCalledWith(
      "all",
      20,
      "{from:ohal from:nicole.ohale@harbor.org from:rob@rkf.com}",
      undefined,
      undefined,
    );
    expect(await response.json()).toMatchObject({ searchPeople: ["Robert O'Hale", "Nicole O'Hale"] });
  });

  it("asks Google about the words and names typed, never the filters", async () => {
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS));
    await search("resume from:ohal has:attachment in:sent");
    expect(askedGoogle().filter(Boolean)).toEqual(["resume", "ohal"]);
  });
});

describe("searching mail by part of the name of someone in Google contacts", () => {
  const withRobertAndNicole =
    "(ohal) OR {from:nicole.ohale@harbor.org to:nicole.ohale@harbor.org " +
    "cc:nicole.ohale@harbor.org bcc:nicole.ohale@harbor.org " +
    "from:rob@rkf.com to:rob@rkf.com cc:rob@rkf.com bcc:rob@rkf.com}";

  it("also searches the mail of contacts the CRM doesn't have", async () => {
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS, SAVED_CONTACTS));
    m.find.mockResolvedValue([robert]);
    m.other.mockImplementation(answers({ ohal: [nicole] }));
    const response = await GET(request("folder=all&q=ohal"));
    expect(response.status).toBe(200);
    expect(m.folder).toHaveBeenCalledWith("all", 20, withRobertAndNicole, undefined, undefined);
    expect(await response.json()).toMatchObject({
      searchQuery: withRobertAndNicole,
      searchPeople: ["Robert O'Hale", "Nicole O'Hale"],
    });
  });

  it("asks Google about each typed word of three letters or more, as typed, and at most three", async () => {
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS, SAVED_CONTACTS));
    await GET(request(`folder=all&q=${encodeURIComponent("Nicole O'Hal jo nicole resume 2024 harbor")}`));
    expect(askedGoogle().filter(Boolean).sort()).toEqual(
      ["Nicole", "Nicole", "O'Hal", "O'Hal", "resume", "resume"],
    );
  });

  it("uses Google's contacts when the CRM lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS));
    m.find.mockRejectedValue(new Error("pool exhausted"));
    m.other.mockImplementation(answers({ ohal: [nicole] }));
    await GET(request("folder=all&q=ohal"));
    expect(m.folder).toHaveBeenCalledWith(
      "all",
      20,
      "(ohal) OR {from:nicole.ohale@harbor.org to:nicole.ohale@harbor.org " +
        "cc:nicole.ohale@harbor.org bcc:nicole.ohale@harbor.org}",
      undefined,
      undefined,
    );
  });

  it("goes on with the CRM's people alone, asking Google nothing, until contacts are allowed", async () => {
    m.find.mockResolvedValue([robert]);
    const response = await GET(request("folder=all&q=ohal"));
    expect(response.status).toBe(200);
    expect(m.other).not.toHaveBeenCalled();
    expect(m.saved).not.toHaveBeenCalled();
    expect(m.folder).toHaveBeenCalledWith("all", 20, withRobert, undefined, undefined);
    const body = await response.json();
    expect(body).toMatchObject({ searchPeople: ["Robert O'Hale"] });
    expect(body).not.toHaveProperty("code");
  });

  it.each([
    "People API has not been used in project 1234 before or it is disabled.",
    "Request had insufficient authentication scopes.",
  ])("goes on with the CRM's people, never asking to reconnect, when Google says: %s", async (message) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS, SAVED_CONTACTS));
    m.find.mockResolvedValue([robert]);
    m.other.mockRejectedValue(new Error(message));
    const response = await GET(request("folder=all&q=ohal"));
    expect(response.status).toBe(200);
    expect(m.folder).toHaveBeenCalledWith("all", 20, withRobert, undefined, undefined);
    const body = await response.json();
    expect(body).toMatchObject({ searchPeople: ["Robert O'Hale"] });
    expect(body).not.toHaveProperty("code");
    expect(error).toHaveBeenCalled();
  });

  it("logs what went wrong with Google, but not the request it carried", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS));
    m.find.mockResolvedValue([robert]);
    // As Google's client fails a token refresh: the error holds the request,
    // and the request holds the refresh token.
    m.other.mockRejectedValue(Object.assign(new Error("backend_error"), {
      status: 503,
      config: {
        url: "https://oauth2.googleapis.com/token",
        method: "POST",
        data: new URLSearchParams({ refresh_token: "1//refresh-arturo", grant_type: "refresh_token" }),
      },
    }));
    await GET(request("folder=all&q=ohal"));
    const logged = error.mock.calls.map((call) => format(...call)).join("\n");
    expect(logged).toContain("backend_error");
    expect(logged).toContain("503");
    expect(logged).not.toContain("1//refresh-arturo");
  });

  it("asks Google about words, not numbers", async () => {
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS));
    await GET(request(`folder=all&q=${encodeURIComponent("march invoice 2024 ohal")}`));
    expect(askedGoogle().filter(Boolean)).toEqual(["march", "invoice", "ohal"]);
  });

  it("does not hold the search for slow Google contacts", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS));
    m.find.mockResolvedValue([robert]);
    m.other.mockReturnValue(new Promise(() => {}));
    const pending = GET(request("folder=all&q=ohal"));
    await vi.advanceTimersByTimeAsync(1500);
    expect((await pending).status).toBe(200);
    expect(m.folder).toHaveBeenCalledWith("all", 20, withRobert, undefined, undefined);
  });

  it("asks Google nothing for a search's later pages", async () => {
    m.tokens.mockResolvedValue(signIn(OTHER_CONTACTS, SAVED_CONTACTS));
    await GET(request(`folder=all&q=${encodeURIComponent(withRobertAndNicole)}&exact=1&pageToken=page-2`));
    expect(m.other).not.toHaveBeenCalled();
    expect(m.saved).not.toHaveBeenCalled();
    expect(m.folder).toHaveBeenCalledWith("all", 20, withRobertAndNicole, undefined, "page-2");
  });
});
