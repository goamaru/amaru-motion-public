import { describe, expect, it } from "vitest";
import {
  canResumeDraftInReplyCard,
  findThreadReplyDraft,
  resolveActiveThreadMessageId,
  resolveThreadActionMessage,
  toThreadHistoryMessages,
} from "@/lib/email-thread-view";

/** Gmail returns a thread oldest-first; every fixture here keeps that order. */
const OLDEST = { id: "m1" };
const MIDDLE = { id: "m2" };
const NEWEST = { id: "m3" };
const THREAD = [OLDEST, MIDDLE, NEWEST];

describe("resolveActiveThreadMessageId", () => {
  it("keeps the reader on the message they were reading when the thread reloads", () => {
    expect(resolveActiveThreadMessageId(THREAD, "m1")).toBe("m1");
  });

  it("keeps the reader in place when a newer message arrives", () => {
    const grown = [...THREAD, { id: "m4" }];

    expect(resolveActiveThreadMessageId(grown, "m2")).toBe("m2");
  });

  it("falls back to the newest message when the active one is gone", () => {
    expect(resolveActiveThreadMessageId(THREAD, "deleted")).toBe("m3");
  });

  it("falls back to the newest message when nothing was active", () => {
    expect(resolveActiveThreadMessageId(THREAD, null)).toBe("m3");
  });

  it("returns null for an empty thread", () => {
    expect(resolveActiveThreadMessageId([], "m1")).toBeNull();
  });
});

describe("resolveThreadActionMessage", () => {
  it("targets the newest message of the thread", () => {
    expect(resolveThreadActionMessage(THREAD, null)).toBe(NEWEST);
  });

  it("targets the only message of a one-message thread", () => {
    expect(resolveThreadActionMessage([OLDEST], null)).toBe(OLDEST);
  });

  /* Re-syncs hand back freshly parsed objects; returning the one already held
     keeps the reply card from re-rendering every minute for no reason. */
  it("keeps the object it already has when the newest is unchanged", () => {
    const refetched = { id: "m3" };

    expect(resolveThreadActionMessage([OLDEST, MIDDLE, refetched], NEWEST)).toBe(
      NEWEST
    );
  });

  /* The bug: a reply card that still answers whoever was newest when the thread
     was opened addresses the wrong person once someone else writes in. */
  it("follows the thread when a newer message arrives", () => {
    const arrived = { id: "m4" };

    expect(resolveThreadActionMessage([...THREAD, arrived], NEWEST)).toBe(arrived);
  });

  it("holds still while a reply is being written", () => {
    const arrived = { id: "m4" };

    expect(
      resolveThreadActionMessage([...THREAD, arrived], NEWEST, {
        draftInProgress: true,
      })
    ).toBe(NEWEST);
  });

  /* With nothing yet to hold, holding would leave the reply card answering
     no one at all. */
  it("takes the newest message when there is nothing yet to hold", () => {
    expect(resolveThreadActionMessage(THREAD, null, { draftInProgress: true })).toBe(NEWEST);
  });

  it("keeps what it has rather than blanking on an empty thread", () => {
    expect(resolveThreadActionMessage([], NEWEST)).toBe(NEWEST);
  });

  /* The bug: Gmail keeps an unsent draft inside its thread, newest of all. As
     the reply target it addressed the reply card to the user themselves and
     quoted their own unsent words. */
  it("answers the newest sent message, never the user's unsent draft", () => {
    const draft = { id: "d1", labels: ["DRAFT"] };

    expect(resolveThreadActionMessage([...THREAD, draft], null)).toBe(NEWEST);
  });

  it("keeps a thread that is nothing but a draft readable", () => {
    const draft = { id: "d1", labels: ["DRAFT"] };

    expect(resolveThreadActionMessage([draft], null)).toBe(draft);
  });
});

describe("findThreadReplyDraft", () => {
  it("finds the newest draft Gmail can address by draft id", () => {
    const older = { id: "d1", labels: ["DRAFT"], draftId: "r-1" };
    const newer = { id: "d2", labels: ["DRAFT"], draftId: "r-2" };

    expect(findThreadReplyDraft([OLDEST, older, MIDDLE, newer])).toBe(newer);
  });

  /* Without its draft id a draft can be read but not saved back to. */
  it("ignores a draft whose draft id is unknown", () => {
    expect(findThreadReplyDraft([OLDEST, { id: "d1", labels: ["DRAFT"] }])).toBeNull();
  });

  it("returns null for a thread without drafts", () => {
    expect(findThreadReplyDraft(THREAD)).toBeNull();
  });
});

describe("canResumeDraftInReplyCard", () => {
  /* Who the card's Send reaches: the sender, or on the user's own message the
     people it went to (buildReplyRecipients). */
  const answering = ["Samir Farah <samir@example.test>"];
  const plainReply = {
    to: "Samir Farah <samir@example.test>",
    cc: "",
    bcc: "",
    mode: "reply" as const,
    attachments: [],
  };

  it("resumes a plain reply to the person the card answers", () => {
    expect(canResumeDraftInReplyCard(plainReply, answering)).toBe(true);
  });

  it("matches the address regardless of case or display name", () => {
    expect(
      canResumeDraftInReplyCard({ ...plainReply, to: "SAMIR@example.test" }, answering)
    ).toBe(true);
  });

  it("treats a sender named with a bare comma as the one person they are", () => {
    expect(
      canResumeDraftInReplyCard(
        { ...plainReply, to: "Anthropic, PBC <billing@anthropic.example>" },
        ["Anthropic, PBC <billing@anthropic.example>"]
      )
    ).toBe(true);
  });

  /* A follow-up of the user's own answers everyone it went to. */
  it("resumes a reply to the several people the card answers, in any order", () => {
    expect(
      canResumeDraftInReplyCard(
        { ...plainReply, to: "Ana <ana@example.test>, Ben <ben@example.test>" },
        ["Ben <ben@example.test>", "Ana <ana@example.test>"]
      )
    ).toBe(true);
  });

  /* The card has no copy, blind-copy or attachment fields; resuming these in
     it would quietly drop recipients or files on the next save. */
  it.each([
    ["copies someone", { cc: "Ana Lopez <ana@example.test>" }],
    ["blind-copies someone", { bcc: "ana@example.test" }],
    ["carries attachments", { attachments: [{ attachmentId: "a1" }] }],
    ["is a forward", { mode: "forward" as const }],
    ["is a reply-all", { mode: "reply-all" as const }],
    ["is addressed to someone else", { to: "ana@example.test" }],
    ["is addressed to more people than the card answers", { to: "samir@example.test, ana@example.test" }],
  ])("leaves a draft that %s to the full composer", (_label, change) => {
    expect(canResumeDraftInReplyCard({ ...plainReply, ...change }, answering)).toBe(false);
  });

  it("does not resume without anyone to reply to", () => {
    expect(canResumeDraftInReplyCard(plainReply, [])).toBe(false);
  });
});

describe("toThreadHistoryMessages", () => {
  it("keeps every message of a real conversation", () => {
    expect(toThreadHistoryMessages(THREAD)).toEqual(THREAD);
  });

  it("collapses a lone message, which is not a conversation", () => {
    expect(toThreadHistoryMessages([OLDEST])).toEqual([]);
  });

  it("collapses an empty thread", () => {
    expect(toThreadHistoryMessages([])).toEqual([]);
  });
});
