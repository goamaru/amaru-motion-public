import { afterEach, describe, expect, it, vi } from "vitest";
import { saveReplyDraft, sendReplyDraft } from "@/lib/email-reply";

/* Gmail gives a draft a new message id each time it is saved. The reply
   helpers pass on the id a save left, so a reply box can tell its own saves
   from a change made in Email. */

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Answers by "METHOD url"; anything else is a test mistake. */
function stubFetch(answers: Record<string, () => Response | Promise<Response>>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(input)}`;
      const answer = answers[key];
      if (!answer) throw new Error(`Unexpected request: ${key}`);
      return answer();
    }),
  );
}

const forms = { update: () => new FormData(), create: () => new FormData() };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("saving a reply's Gmail draft", () => {
  it("says the message id the save left", async () => {
    stubFetch({
      "PATCH /api/email/drafts/d-1": () => json({ draftId: "d-1", messageId: "msg-2" }),
    });
    expect(await saveReplyDraft("d-1", forms)).toEqual({
      ok: true,
      gone: false,
      draftId: "d-1",
      messageId: "msg-2",
    });
  });

  it("says it for a new draft too, including one made because the old one was gone", async () => {
    stubFetch({
      "PATCH /api/email/drafts/d-1": () => json({ error: "This draft is no longer in Gmail." }, 404),
      "POST /api/email/drafts": () => json({ draftId: "d-2", messageId: "msg-9" }, 201),
    });
    expect(await saveReplyDraft("d-1", forms)).toEqual({
      ok: true,
      gone: true,
      draftId: "d-2",
      messageId: "msg-9",
    });
  });

  it("has no id to say when the server gave none", async () => {
    stubFetch({ "POST /api/email/drafts": () => json({ draftId: "d-2" }, 201) });
    expect(await saveReplyDraft(null, forms)).toMatchObject({ ok: true, messageId: null });
  });
});

describe("sending a reply from its Gmail draft", () => {
  it("says what it saved into the draft when Outbox wouldn't take it", async () => {
    stubFetch({
      "PATCH /api/email/drafts/d-1": () => json({ draftId: "d-1", messageId: "msg-3" }),
      "POST /api/email/drafts/d-1/schedule": () => json({ error: "Outbox is busy." }, 500),
    });
    expect(await sendReplyDraft("d-1", new FormData())).toEqual({
      ok: false,
      reason: "failed",
      message: "Outbox is busy.",
      savedMessageId: "msg-3",
    });
  });

  it("says it when Outbox's answer never came, too", async () => {
    stubFetch({
      "PATCH /api/email/drafts/d-1": () => json({ draftId: "d-1", messageId: "msg-3" }),
      "POST /api/email/drafts/d-1/schedule": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    expect(await sendReplyDraft("d-1", new FormData())).toMatchObject({
      ok: false,
      reason: "unconfirmed",
      savedMessageId: "msg-3",
    });
  });

  it("has nothing saved to say when the save itself failed", async () => {
    stubFetch({
      "PATCH /api/email/drafts/d-1": () => json({ error: "Gmail is busy." }, 500),
    });
    const sent = await sendReplyDraft("d-1", new FormData());
    expect(sent).toMatchObject({ ok: false, reason: "failed", message: "Gmail is busy." });
    expect(sent).not.toHaveProperty("savedMessageId");
  });
});
