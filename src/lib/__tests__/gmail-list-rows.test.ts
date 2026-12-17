import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeMessage = { id: string; subject: string; internalDate: string; labelIds: string[] };
type FakeThread = { historyId: string; messages: FakeMessage[] };
type FakeMailbox = { listed: string[]; threads: Map<string, FakeThread> };

const m = vi.hoisted(() => ({
  user: "rows",
  mailboxes: new Map<string, FakeMailbox>(),
  list: vi.fn(), get: vi.fn(), profile: vi.fn(), history: vi.fn(),
}));
vi.mock("googleapis", () => {
  class OAuth2 { setCredentials() {} on() {} }
  return { google: { auth: { OAuth2 }, gmail: () => ({ users: { getProfile: m.profile,
    history: { list: m.history }, threads: { get: m.get, list: m.list } } }) } };
});
vi.mock("../acting-user", () => ({ requireActingUserId: async () => m.user }));
vi.mock("../google-account-tokens", () => ({ invalidateGoogleAccountTokens: vi.fn(), readGoogleAccountTokens: async () => ({ access_token: "fixture", refresh_token: "fixture", expires_at: 9999999999 }), writeGoogleAccessToken: vi.fn() }));
vi.mock("../db", () => ({ query: vi.fn() }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
import { listMessagesByFolder, listMessagesByLabel, refreshGmailMailbox } from "../google-gmail";

/* Gmail leaves out of a partial response every field `fields` doesn't ask
   for. These are the ones a list row is built from: a request that forgets
   one gets an answer without it here, as it would from Gmail. */
const ROW_FIELDS = ["threads", "nextPageToken", "id", "historyId", "messages", "threadId", "labelIds", "snippet", "internalDate", "payload", "headers"];
function honorFields<T>(fields: string | undefined, data: T): T {
  if (!fields) return data;
  const asked = new Set(fields.split(/[^A-Za-z]+/));
  const dropped = new Set(ROW_FIELDS.filter((field) => !asked.has(field)));
  const strip = (value: unknown): unknown => Array.isArray(value) ? value.map(strip)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([key]) => !dropped.has(key)).map(([key, inner]) => [key, strip(inner)]))
      : value;
  return strip(data) as T;
}

const mail = (id: string, subject: string, options: { unread?: boolean; at?: number } = {}): FakeMessage => ({
  id, subject, internalDate: String(options.at ?? 1_000), labelIds: options.unread ? ["INBOX", "UNREAD"] : ["INBOX"],
});
const thread = (historyId: string, ...messages: FakeMessage[]): FakeThread => ({ historyId, messages });
function useMailbox(user: string, threads: Record<string, FakeThread>, listed = Object.keys(threads)): FakeMailbox {
  const mailbox = { listed, threads: new Map(Object.entries(threads)) };
  m.mailboxes.set(user, mailbox);
  m.user = user;
  return mailbox;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.profile.mockResolvedValue({ data: { historyId: "900" } });
  m.history.mockResolvedValue({ data: { history: [] } });
  m.list.mockImplementation(async (params: { fields?: string }) => {
    const mailbox = m.mailboxes.get(m.user)!;
    return { data: honorFields(params.fields, {
      threads: mailbox.listed.map((id) => ({ id, snippet: `About ${id}`, historyId: mailbox.threads.get(id)!.historyId })),
      resultSizeEstimate: mailbox.listed.length,
    }) };
  });
  m.get.mockImplementation(async (params: { id: string; fields?: string }) => {
    const found = m.mailboxes.get(m.user)!.threads.get(params.id)!;
    return { data: honorFields(params.fields, {
      id: params.id,
      historyId: found.historyId,
      messages: found.messages.map((message) => ({
        id: message.id, threadId: params.id, labelIds: message.labelIds, snippet: `Text of ${message.subject}`,
        historyId: found.historyId, internalDate: message.internalDate, sizeEstimate: 2048,
        payload: { partId: "", mimeType: "multipart/alternative", filename: "", body: { size: 0 }, headers: [
          { name: "From", value: "Dana Reyes <dana@example.test>" },
          { name: "To", value: "reader@example.test" },
          { name: "Subject", value: message.subject },
          { name: "Date", value: "Wed, 15 Oct 2026 12:00:00 -0400" },
        ] },
      })),
    }) };
  });
});

describe("conversation rows in a Gmail list", () => {
  it("reuses a row while Gmail reports the same historyId, even after a refresh", async () => {
    useMailbox("rows-unchanged", {
      t1: thread("11", mail("m1", "Quarterly numbers")),
      t2: thread("21", mail("m2", "Lunch on Friday?")),
      t3: thread("31", mail("m3", "Invoice 42")),
    });
    await listMessagesByFolder("inbox", 20);

    await refreshGmailMailbox();
    const rows = (await listMessagesByFolder("inbox", 20)).messages;

    expect(rows.map((row) => row.subject)).toEqual(["Quarterly numbers", "Lunch on Friday?", "Invoice 42"]);
    expect(m.list).toHaveBeenCalledTimes(2);
    expect(m.get).toHaveBeenCalledTimes(3);
  });

  it("re-reads only the conversation whose historyId moved, and lists its new state", async () => {
    const mailbox = useMailbox("rows-changed", {
      t1: thread("11", mail("m1", "Quarterly numbers")),
      t2: thread("21", mail("m2", "Lunch on Friday?")),
      t3: thread("31", mail("m3", "Invoice 42")),
    });
    await listMessagesByFolder("inbox", 20);
    // A reply lands in t2: Gmail moves its historyId and lists it first.
    mailbox.threads.set("t2", thread("22", mail("m2", "Lunch on Friday?"), mail("m2-reply", "Re: Lunch on Friday?", { unread: true, at: 2_000 })));
    mailbox.listed = ["t2", "t1", "t3"];

    await refreshGmailMailbox();
    const rows = (await listMessagesByFolder("inbox", 20)).messages;

    expect(m.get).toHaveBeenCalledTimes(4);
    expect(m.get.mock.calls.at(-1)?.[0].id).toBe("t2");
    expect(rows.map((row) => row.id)).toEqual(["m2-reply", "m1", "m3"]);
    expect(rows[0]).toMatchObject({ subject: "Re: Lunch on Friday?", isRead: false });
  });

  it("never serves one mailbox's row to another with the same thread and historyId", async () => {
    useMailbox("rows-owner", { t1: thread("11", mail("m1", "Owner's mail")) });
    await listMessagesByFolder("inbox", 20);

    useMailbox("rows-colleague", { t1: thread("11", mail("m1", "Colleague's mail")) });
    const rows = (await listMessagesByFolder("inbox", 20)).messages;

    expect(rows.map((row) => row.subject)).toEqual(["Colleague's mail"]);
    expect(m.get).toHaveBeenCalledTimes(2);
  });

  it("reads a conversation once when two lists need it at the same moment", async () => {
    useMailbox("rows-together", { t1: thread("11", mail("m1", "Board meeting moved")) });

    await Promise.all([listMessagesByFolder("inbox", 20), listMessagesByFolder("starred", 20)]);

    expect(m.get).toHaveBeenCalledTimes(1);
  });

  it("forgets the rows listed longest ago instead of growing without end", async () => {
    const threads = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, index) => [`t${index}`, thread(`h${index}`, mail(`m${index}`, `Mail ${index}`))])
    );
    const mailbox = useMailbox("rows-bounded", threads);
    await listMessagesByFolder("inbox", 20);
    mailbox.listed = ["t0", "t4999"];

    await refreshGmailMailbox();
    await listMessagesByFolder("inbox", 20);

    // The newest row is still kept; the oldest had to make room.
    expect(m.get.mock.calls.slice(5_000).map(([params]) => params.id)).toEqual(["t0"]);
  });
});

describe("conversations the screen already holds", () => {
  it("lists each conversation with the historyId Gmail listed it at", async () => {
    useMailbox("held-version", { t1: thread("11", mail("m1", "Quarterly numbers")) });

    const rows = (await listMessagesByFolder("inbox", 20)).messages;

    expect(rows[0]).toMatchObject({ threadId: "t1", threadHistoryId: "11", subject: "Quarterly numbers" });
  });

  it("reads only what the screen doesn't hold at the listed historyId, and leaves the rest blank", async () => {
    useMailbox("held-skip", {
      t1: thread("11", mail("m1", "Quarterly numbers")),
      t2: thread("21", mail("m2", "Lunch on Friday?")),
      t3: thread("31", mail("m3", "Invoice 42")),
    });
    // The screen holds t1 as listed, and t3 from before its latest change.
    const held = new Map([["t1", "11"], ["t3", "30"]]);

    const rows = (await listMessagesByFolder("inbox", 20, undefined, undefined, undefined, held)).messages;

    expect(m.get.mock.calls.map(([params]) => params.id).sort()).toEqual(["t2", "t3"]);
    expect(rows[0]).toMatchObject({ kept: true, threadId: "t1", threadHistoryId: "11", subject: "" });
    expect(rows.slice(1).map((row) => [row.subject, row.kept])).toEqual([
      ["Lunch on Friday?", undefined],
      ["Invoice 42", undefined],
    ]);
  });

  it("never hands one screen's blank rows to a list that holds nothing", async () => {
    useMailbox("held-private", { t1: thread("11", mail("m1", "Quarterly numbers")) });
    await listMessagesByFolder("inbox", 20, undefined, undefined, undefined, new Map([["t1", "11"]]));

    const rows = (await listMessagesByFolder("inbox", 20)).messages;

    expect(rows[0]).toMatchObject({ subject: "Quarterly numbers" });
    expect(rows[0].kept).toBeUndefined();
  });

  it("holds rows for a custom folder too", async () => {
    useMailbox("held-label", {
      t1: thread("11", mail("m1", "Quarterly numbers")),
      t2: thread("21", mail("m2", "Lunch on Friday?")),
    });

    const rows = (await listMessagesByLabel("Label_work", 20, undefined, undefined, new Map([["t2", "21"]]))).messages;

    expect(m.get.mock.calls.map(([params]) => params.id)).toEqual(["t1"]);
    expect(rows.map((row) => row.kept ?? false)).toEqual([false, true]);
  });
});
