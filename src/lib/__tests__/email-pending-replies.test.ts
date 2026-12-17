import { describe, expect, it } from "vitest";
import {
  departedOutboxItems,
  matchSentReplies,
  nextOutboxCheckDelay,
  outboxStatusText,
} from "@/lib/email-pending-replies";
import type { EmailOutboxItem } from "@/lib/types";

const NOW = Date.parse("2026-10-15T19:04:24.922Z");
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

/** A reply as Outbox lists it, a minute before it goes. */
function item(overrides: Partial<EmailOutboxItem> = {}): EmailOutboxItem {
  return {
    id: "outbox-1",
    to: "Marianne Linden-Allen <marianne@example.test>",
    cc: null,
    subject: "Re: Following Up",
    htmlBody: "<p>Tuesday afternoon works.</p>",
    attachments: [],
    status: "queued",
    threadId: "thread-1",
    sendAt: at(60_000),
    attempts: 0,
    lastError: null,
    nextRetryAt: null,
    sentAt: null,
    gmailMessageId: null,
    createdAt: at(0),
    updatedAt: at(0),
    ...overrides,
  };
}

describe("emails leaving Outbox", () => {
  it("counts an email that was waiting and is no longer listed, whoever sent it", () => {
    const waiting = item();
    expect(departedOutboxItems([waiting], [])).toEqual([waiting]);
  });

  it("counts one that was mid-send when it disappeared", () => {
    const sending = item({ status: "sending" });
    expect(departedOutboxItems([sending], [])).toEqual([sending]);
  });

  it("does not count an email still waiting, or one that failed", () => {
    const waiting = item();
    const sending = item({ id: "outbox-2", status: "sending" });
    expect(
      departedOutboxItems([waiting, sending], [waiting, { ...sending, status: "failed" }])
    ).toEqual([]);
  });

  it("does not count a failed email that was then cancelled", () => {
    expect(departedOutboxItems([item({ status: "failed" })], [])).toEqual([]);
  });

  it("does not count an email it is seeing for the first time", () => {
    expect(departedOutboxItems([], [item()])).toEqual([]);
  });
});

describe("when to ask Outbox again", () => {
  it("has nothing to ask while nothing is waiting", () => {
    expect(nextOutboxCheckDelay([], NOW)).toBeNull();
    expect(nextOutboxCheckDelay([item({ status: "failed" })], NOW)).toBeNull();
  });

  it("waits for the earliest send time, and not long past it", () => {
    const delay = nextOutboxCheckDelay(
      [item({ id: "later", sendAt: at(90_000) }), item({ sendAt: at(60_000) })],
      NOW
    );
    expect(delay).toBeGreaterThanOrEqual(60_000);
    expect(delay).toBeLessThan(61_000);
  });

  it("waits for a failed send's retry time", () => {
    const retrying = item({ attempts: 1, sendAt: at(5_000), nextRetryAt: at(120_000) });
    const delay = nextOutboxCheckDelay([retrying], NOW);
    expect(delay).toBeGreaterThanOrEqual(120_000);
    expect(delay).toBeLessThan(121_000);
  });

  it("checks back within a couple of seconds while an email is being sent", () => {
    const delay = nextOutboxCheckDelay([item({ status: "sending" }), item({ id: "b" })], NOW);
    expect(delay).toBeGreaterThan(0);
    expect(delay).toBeLessThanOrEqual(2_000);
  });

  it("checks an overdue email again shortly, without spinning", () => {
    const delay = nextOutboxCheckDelay([item({ sendAt: at(-5_000) })], NOW);
    expect(delay).toBeGreaterThanOrEqual(1_000);
    expect(delay).toBeLessThanOrEqual(2_000);
  });

  // A worker that died mid-send leaves it "sending" until the server gives up
  // on it, ten minutes on: the screen must not ask every second and a half.
  it("backs off from an email that has been mid-send for a while", () => {
    const stuck = item({ status: "sending", updatedAt: at(-60_000) });
    expect(nextOutboxCheckDelay([stuck], NOW)).toBeGreaterThanOrEqual(10_000);
  });

  it("backs off from an email long overdue that still hasn't gone", () => {
    expect(nextOutboxCheckDelay([item({ sendAt: at(-60_000) })], NOW)).toBeGreaterThanOrEqual(10_000);
  });

  it("looks again within five minutes, even for a send scheduled for tomorrow", () => {
    const delay = nextOutboxCheckDelay([item({ sendAt: at(24 * 60 * 60_000) })], NOW);
    expect(delay).toBeLessThanOrEqual(5 * 60_000);
  });
});

describe("what Outbox says about an email", () => {
  it("counts down in seconds through the undo minute", () => {
    expect(outboxStatusText(item({ sendAt: at(42_000) }), NOW)).toBe("Sending in 42s");
  });

  it("reads a send scheduled hours away in hours, not thousands of seconds", () => {
    expect(outboxStatusText(item({ sendAt: at(3 * 60 * 60_000) }), NOW)).toBe("Sending in 3h");
  });

  it("says it is sending once its time has come", () => {
    expect(outboxStatusText(item({ sendAt: at(-1) }), NOW)).toBe("Sending now...");
    expect(outboxStatusText(item({ status: "sending" }), NOW)).toBe("Sending now...");
  });

  it("says why a send failed, and when it will try again", () => {
    expect(outboxStatusText(item({ status: "failed", lastError: "Gmail is down" }), NOW)).toBe(
      "Send failed: Gmail is down"
    );
    expect(
      outboxStatusText(
        item({ attempts: 1, lastError: "Gmail is down", sendAt: at(120_000), nextRetryAt: at(120_000) }),
        NOW
      )
    ).toBe("Retrying in 2m (attempt 1 failed) — Gmail is down");
  });
});

describe("finding a sent reply in its conversation", () => {
  const dated = (offsetMs: number) => new Date(NOW + offsetMs).toUTCString();
  // Sent the day before; Marianne's answer this morning.
  const asked = { id: "msg-asked", labels: ["SENT"], date: dated(-86_400_000) };
  const answered = { id: "msg-answered", labels: ["INBOX"], date: dated(-3_600_000) };
  const sentAt = (id: string, offsetMs: number) => ({ id, labels: ["SENT"], date: dated(offsetMs) });

  it("finds the very email Gmail made, when Outbox has said which", () => {
    const reply = item({ gmailMessageId: "gmail-1" });
    const thread = [asked, answered, sentAt("other", 30_000), sentAt("gmail-1", 61_000)];
    expect(matchSentReplies([reply], thread, new Set())).toEqual([
      { outboxId: "outbox-1", messageId: "gmail-1" },
    ]);
  });

  it("otherwise finds the first sent email dated after the reply was queued", () => {
    const thread = [asked, answered, sentAt("gmail-1", 61_000)];
    expect(matchSentReplies([item()], thread, new Set())).toEqual([
      { outboxId: "outbox-1", messageId: "gmail-1" },
    ]);
  });

  // The 46 s report's twin: the thread was read with the email already in it.
  it("finds it even when the conversation already showed it", () => {
    expect(matchSentReplies([item()], [asked, answered, sentAt("gmail-1", 61_000)], new Set())).toHaveLength(1);
  });

  it("finds nothing in mail from before the reply was queued", () => {
    expect(matchSentReplies([item()], [asked, answered], new Set())).toEqual([]);
  });

  it("does not take a draft or someone else's email for the reply", () => {
    const thread = [
      asked,
      answered,
      { id: "draft-1", labels: ["DRAFT"], date: dated(61_000) },
      { id: "from-marianne", labels: ["INBOX", "UNREAD"], date: dated(61_000) },
    ];
    expect(matchSentReplies([item()], thread, new Set())).toEqual([]);
  });

  it("does not take an email already found for an earlier reply", () => {
    const thread = [asked, answered, sentAt("gmail-1", 61_000)];
    expect(matchSentReplies([item()], thread, new Set(["gmail-1"]))).toEqual([]);
  });

  // A note sent from the phone in the same minute is not the reply.
  it("prefers the sent email that says what the reply says", () => {
    const fromPhone = { ...sentAt("from-phone", 20_000), snippet: "Running 5 minutes late" };
    const reply = { ...sentAt("gmail-1", 61_000), snippet: "Tuesday afternoon works. -- Arturo" };
    expect(matchSentReplies([item()], [asked, answered, fromPhone, reply], new Set())).toEqual([
      { outboxId: "outbox-1", messageId: "gmail-1" },
    ]);
  });

  it("gives each reply its own email, earliest send first", () => {
    const first = item({ id: "outbox-1", sendAt: at(60_000) });
    const second = item({ id: "outbox-2", sendAt: at(65_000), createdAt: at(5_000) });
    const oneSent = [asked, answered, sentAt("gmail-1", 61_000)];
    expect(matchSentReplies([second, first], oneSent, new Set())).toEqual([
      { outboxId: "outbox-1", messageId: "gmail-1" },
    ]);
    const bothSent = [...oneSent, sentAt("gmail-2", 66_000)];
    expect(matchSentReplies([second, first], bothSent, new Set())).toEqual([
      { outboxId: "outbox-1", messageId: "gmail-1" },
      { outboxId: "outbox-2", messageId: "gmail-2" },
    ]);
  });
});
