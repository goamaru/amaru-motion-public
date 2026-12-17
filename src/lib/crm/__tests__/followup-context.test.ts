import { describe, expect, it } from "vitest";
import { followupContext } from "../followup-context";
import { deriveFollowup, type FollowupFacts } from "../followups";
import { dayInNewYork } from "../dates";
const facts: FollowupFacts & { ai_summary: string | null } = {
  is_business: true,
  hidden: false,
  archived_at: null,
  closed_at: null,
  last_inbound_at: null,
  last_outbound_at: "2026-09-16T15:00:00Z",
  human_outbound_count: 1,
  needs_reply: false,
  followup_needed: true,
  ai_status: "done",
  ai_summary: "You asked Sam which workshop topics would be useful.",
  snoozed_until: null,
  wait_until: null,
  wait_reason: null,
};
function explain(
  patch: Partial<typeof facts> = {},
  at = "2026-10-07T16:00:00Z",
) {
  const f = { ...facts, ...patch },
    now = new Date(at);
  return followupContext(
    f,
    deriveFollowup(f, dayInNewYork(now), [4, 7, 14], 90, now),
    now,
  );
}
describe("contextual follow-up reminders", () => {
  it("combines the actual exchange age, saved context and due reason", () => {
    expect(explain()).toEqual({
      elapsed: "You last reached out 21 days ago.",
      summary: facts.ai_summary,
      why: "No newer human reply is recorded. Your first follow-up is due.",
    });
  });
  it("changes the reminder when a new human reply arrives", () => {
    expect(
      explain({ last_inbound_at: "2026-10-07T15:00:00Z", needs_reply: true }),
    ).toMatchObject({
      elapsed: "Their last message was today.",
      why: "Their latest message needs your response.",
    });
  });
  it("withholds stale model context and expresses uncertainty when sorting is pending", () => {
    expect(
      explain({
        ai_status: "pending",
        last_inbound_at: "2026-10-06T15:00:00Z",
      }),
    ).toEqual({
      elapsed: "Last recorded message from them was yesterday.",
      summary: null,
      why: "This conversation has not been checked for an outstanding action. Open it to review the latest exchange.",
    });
  });
  it("keeps the saved context while an unchanged conversation is sorted again", () => {
    expect(
      explain({ ai_status: "pending", wait_based_on: "2026-09-16T15:00:00Z" }),
    ).toEqual({
      elapsed: "You last reached out 21 days ago.",
      summary: facts.ai_summary,
      why: "No newer human reply is recorded. Your first follow-up is due.",
    });
  });
  it("withholds the saved context once newer mail is waiting to be sorted", () => {
    expect(
      explain({ ai_status: "pending", wait_based_on: "2026-09-10T15:00:00Z" })
        .summary,
    ).toBeNull();
    expect(
      explain({
        ai_status: "pending",
        needs_reply: true,
        last_inbound_at: "2026-10-07T15:00:00Z",
        wait_based_on: "2026-10-06T15:00:00Z",
      }),
    ).toMatchObject({
      summary: null,
      why: "Review their latest message to see whether it needs a response.",
    });
  });
  it("does not tell the user to nudge before their selected date or during a snooze", () => {
    expect(explain({ last_outbound_at: "2026-10-06T15:00:00Z" }).why).toContain(
      "coming up",
    );
    expect(
      explain({ wait_until: "2026-10-15", wait_reason: "out_of_office" }).why,
    ).toBe("Away until this date");
    expect(explain({ snoozed_until: "2026-10-15" }).why).toBe("Snoozed");
  });
  it("explains the reminder after their time away", () => {
    // You wrote Oct 2; they were away until Monday, Oct 12.
    expect(
      explain(
        {
          last_outbound_at: "2026-10-02T15:00:00Z",
          wait_until: "2026-10-12",
          wait_reason: "out_of_office",
          wait_based_on: "2026-10-02T15:00:05Z",
          resume_due: "2026-10-12",
        },
        "2026-10-15T16:00:00Z",
      ).why,
    ).toBe("No reply is recorded since they came back from time away.");
  });
  it("counts New York calendar days across the 25-hour DST day", () => {
    expect(
      explain(
        { last_outbound_at: "2026-11-01T04:30:00Z" },
        "2026-11-03T04:30:00Z",
      ).elapsed,
    ).toBe("You last reached out yesterday.");
  });
  it.each([null, "invalid", "2099-10-07T00:00:00Z"])(
    "does not invent an age for %s",
    (last_outbound_at) => {
      expect(
        followupContext(
          { ...facts, last_outbound_at },
          deriveFollowup(facts),
          new Date("2026-10-07T16:00:00Z"),
        ).elapsed,
      ).toBeNull();
    },
  );
});
describe("replies made another way", () => {
  it("counts them as your latest reach-out", () => {
    expect(
      explain({
        last_inbound_at: "2026-10-06T15:00:00Z",
        last_outbound_at: null,
        human_outbound_count: 0,
        needs_reply: true,
        replied_elsewhere_at: "2026-10-07T14:00:00Z",
        reply_confirmed_at: "2026-10-07T14:00:00Z",
      }),
    ).toMatchObject({
      elapsed: "You last reached out today.",
      why: "No newer human reply is recorded. Your first follow-up is coming up.",
    });
  });
});
