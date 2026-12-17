import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, threadsGet, draftsList } = vi.hoisted(() => ({
  query: vi.fn(),
  threadsGet: vi.fn(),
  draftsList: vi.fn(),
}));

vi.mock("googleapis", () => {
  class OAuth2 {
    setCredentials() {}
    on() {}
  }

  return {
    google: {
      auth: { OAuth2 },
      gmail: () => ({
        users: {
          threads: { get: threadsGet },
          drafts: { list: draftsList },
        },
      }),
    },
  };
});

vi.mock("../db", () => ({ query }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
vi.mock("../acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-test"),
  runAsUser: <T,>(_userId: string, work: () => Promise<T>) => work(),
}));

import { getThread, invalidateGmailTokenCache } from "../google-gmail";

function gmailMessage(
  id: string,
  threadId: string,
  options: { labels: string[]; from: string; internalDate: string }
) {
  return {
    id,
    threadId,
    labelIds: options.labels,
    internalDate: options.internalDate,
    snippet: "",
    payload: {
      mimeType: "text/html",
      headers: [
        { name: "From", value: options.from },
        { name: "To", value: "Samir Farah <samir@example.test>" },
        { name: "Subject", value: "Re: Follow Up" },
      ],
      body: { data: Buffer.from("<p>Hello</p>").toString("base64url") },
    },
  };
}

/* Thread results are cached per thread for a few seconds, so every test reads
   a thread of its own. */
function threadWithDraft(threadId: string) {
  return {
    data: {
      messages: [
        gmailMessage(`${threadId}-sent`, threadId, {
          labels: ["INBOX"],
          from: "Samir Farah <samir@example.test>",
          internalDate: "1791374400000",
        }),
        gmailMessage(`${threadId}-draft`, threadId, {
          labels: ["DRAFT"],
          from: "Arturo Natella <arturo@example.test>",
          internalDate: "1791382800000",
        }),
      ],
    },
  };
}

beforeEach(() => {
  query.mockReset();
  threadsGet.mockReset();
  draftsList.mockReset();
  query.mockResolvedValue([
    {
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    },
  ]);
  invalidateGmailTokenCache();
});

describe("getThread draft ids", () => {
  /* Gmail's thread view returns an unsent draft as a plain message with the
     DRAFT label. Saving, sending or discarding it needs the draft's own id,
     which only the drafts listing pairs with the message. */
  it("gives each unsent draft in the thread its Gmail draft id", async () => {
    threadsGet.mockResolvedValue(threadWithDraft("thread-a"));
    draftsList
      .mockResolvedValueOnce({
        data: {
          drafts: [{ id: "r-elsewhere", message: { id: "other-message", threadId: "other" } }],
          nextPageToken: "page-2",
        },
      })
      .mockResolvedValueOnce({
        data: {
          drafts: [{ id: "r-draft", message: { id: "thread-a-draft", threadId: "thread-a" } }],
        },
      });

    const messages = await getThread("thread-a");

    expect(messages.map((message) => [message.id, message.draftId])).toEqual([
      ["thread-a-sent", undefined],
      ["thread-a-draft", "r-draft"],
    ]);
    expect(draftsList).toHaveBeenCalledTimes(2);
    expect(draftsList.mock.calls[1][0]).toMatchObject({ pageToken: "page-2" });
  });

  it("does not list drafts for a thread without one", async () => {
    threadsGet.mockResolvedValue({
      data: {
        messages: [
          gmailMessage("thread-b-sent", "thread-b", {
            labels: ["INBOX"],
            from: "Samir Farah <samir@example.test>",
            internalDate: "1791374400000",
          }),
        ],
      },
    });

    const messages = await getThread("thread-b");

    expect(messages).toHaveLength(1);
    expect(draftsList).not.toHaveBeenCalled();
  });

  /* The conversation is what the reader asked for. A failed lookup leaves the
     draft readable, as it was before, rather than failing the whole thread. */
  it("still returns the thread when the draft lookup fails", async () => {
    threadsGet.mockResolvedValue(threadWithDraft("thread-c"));
    draftsList.mockRejectedValue(new Error("Rate limit exceeded"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const messages = await getThread("thread-c");

    expect(messages.map((message) => message.id)).toEqual(["thread-c-sent", "thread-c-draft"]);
    expect(messages[1].draftId).toBeUndefined();
    consoleError.mockRestore();
  });

  it("keeps the draft ids it found before a later page failed", async () => {
    const thread = threadWithDraft("thread-d");
    thread.data.messages.push(
      gmailMessage("thread-d-second-draft", "thread-d", {
        labels: ["DRAFT"],
        from: "Arturo Natella <arturo@example.test>",
        internalDate: "1791386400000",
      })
    );
    threadsGet.mockResolvedValue(thread);
    draftsList
      .mockResolvedValueOnce({
        data: {
          drafts: [{ id: "r-found", message: { id: "thread-d-draft", threadId: "thread-d" } }],
          nextPageToken: "page-2",
        },
      })
      .mockRejectedValueOnce(new Error("Rate limit exceeded"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const messages = await getThread("thread-d");

    expect(messages.map((message) => message.draftId)).toEqual([undefined, "r-found", undefined]);
    expect(draftsList).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });

  it("says so when a draft's id could not be found", async () => {
    threadsGet.mockResolvedValue(threadWithDraft("thread-e"));
    draftsList.mockResolvedValue({ data: { drafts: [] } });
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const messages = await getThread("thread-e");

    expect(messages[1].draftId).toBeUndefined();
    expect(consoleWarn).toHaveBeenCalled();
    consoleWarn.mockRestore();
  });
});
