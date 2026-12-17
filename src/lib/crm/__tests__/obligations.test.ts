import { describe, expect, it } from "vitest";
import { deriveFollowup, type FollowupFacts } from "../followups";
import {
  compareObligations,
  compareTodayRows,
  conversationStanding,
  isCurrent,
  selectHomeFollowUps,
  type DueReason,
} from "../obligations";
import type { TodayRow } from "../types";

const TODAY = "2026-10-21";
// The same day by the clock, as todayRows has it.
const NOW = new Date("2026-10-21T16:00:00Z");

/** A sorted business conversation with nothing pending; each test sets what it is about. */
const facts = (over: Partial<FollowupFacts> = {}): FollowupFacts => ({
  is_business: true,
  hidden: false,
  archived_at: null,
  closed_at: null,
  last_inbound_at: null,
  last_outbound_at: null,
  human_outbound_count: 0,
  needs_reply: false,
  followup_needed: true,
  ai_status: "done",
  snoozed_until: null,
  snoozed_at: null,
  wait_until: null,
  wait_reason: null,
  wait_based_on: null,
  meeting_end: null,
  resume_due: null,
  followup_cycle_started_at: null,
  reply_confirmed_at: null,
  replied_elsewhere_at: null,
  ...over,
});

/** What the real follow-up rules say about it, and the standing built from that. */
const derive = (over: Partial<FollowupFacts>) => {
  const f = facts(over);
  const followup = deriveFollowup(f, TODAY, [4, 7, 14], 90, NOW);
  return { followup, standing: conversationStanding(f, followup, TODAY) };
};
const standing = (over: Partial<FollowupFacts>) => derive(over).standing;

describe("why an open item is due", () => {
  it("calls a reply they're waiting on a request, from the day they wrote", () => {
    expect(
      standing({ last_inbound_at: "2026-10-19T18:02:00Z", needs_reply: true }),
    ).toEqual({ due_reason: "request", came_due_on: "2026-10-19" });
  });

  it("dates an email by its New York day", () => {
    // 11:30 PM on Oct 7 in New York, already Oct 8 in UTC.
    expect(
      standing({ last_inbound_at: "2026-10-08T03:30:00Z", needs_reply: true }),
    ).toEqual({ due_reason: "request", came_due_on: "2026-10-07" });
    // An email Motion hasn't sorted is dated the same way: 10:30 PM on Oct 20.
    expect(
      standing({
        last_inbound_at: "2026-10-21T02:30:00Z",
        ai_status: "pending",
        needs_reply: null,
        followup_needed: null,
      }),
    ).toEqual({ due_reason: "unsorted", came_due_on: "2026-10-20" });
  });

  it("brings a snoozed reply back as your reminder on the day the snooze ended", () => {
    expect(
      standing({
        last_inbound_at: "2026-08-01T15:00:00Z",
        needs_reply: true,
        snoozed_at: "2026-08-03T15:00:00Z",
        snoozed_until: "2026-10-20",
      }),
    ).toEqual({ due_reason: "reminder", came_due_on: "2026-10-20" });
  });

  it("ignores a snooze that a newer email broke", () => {
    expect(
      standing({
        last_inbound_at: "2026-09-10T15:00:00Z",
        needs_reply: true,
        snoozed_at: "2026-09-01T00:00:00Z",
        snoozed_until: "2026-10-20",
      }),
    ).toEqual({ due_reason: "request", came_due_on: "2026-09-10" });
  });

  it("brings a reply back on the date they asked you to wait for", () => {
    expect(
      standing({
        last_inbound_at: "2026-09-10T15:00:00Z",
        needs_reply: true,
        wait_until: "2026-10-20",
        wait_reason: "asked_to_wait",
        wait_based_on: "2026-09-10T15:00:00Z",
      }),
    ).toEqual({ due_reason: "planned", came_due_on: "2026-10-20" });
  });

  // It comes back as yours on the day the snooze or wait ends. Read as their plain request it would date from the day
  // they wrote, which can be weeks back, and land in Home's older count.
  it("brings a reply back on the day its snooze or wait ends", () => {
    const wrote = { last_inbound_at: "2026-10-19T18:02:00Z", needs_reply: true };
    expect(
      standing({
        ...wrote,
        snoozed_at: "2026-10-20T15:00:00Z",
        snoozed_until: TODAY,
      }),
    ).toEqual({ due_reason: "reminder", came_due_on: TODAY });
    expect(
      standing({
        ...wrote,
        wait_until: TODAY,
        wait_reason: "asked_to_wait",
        wait_based_on: "2026-10-19T18:02:00Z",
      }),
    ).toEqual({ due_reason: "planned", came_due_on: TODAY });
  });

  it("uses whichever of a snooze and a wait ended later", () => {
    const both = {
      last_inbound_at: "2026-08-01T15:00:00Z",
      needs_reply: true,
      snoozed_at: "2026-08-03T15:00:00Z",
      wait_reason: "asked_to_wait",
      wait_based_on: "2026-08-01T15:00:00Z",
    };
    expect(
      standing({
        ...both,
        snoozed_until: "2026-10-15",
        wait_until: "2026-10-19",
      }),
    ).toEqual({ due_reason: "planned", came_due_on: "2026-10-19" });
    expect(
      standing({
        ...both,
        snoozed_until: "2026-10-20",
        wait_until: "2026-10-12",
      }),
    ).toEqual({ due_reason: "reminder", came_due_on: "2026-10-20" });
    // The same day: your own snooze.
    expect(
      standing({
        ...both,
        snoozed_until: "2026-10-19",
        wait_until: "2026-10-19",
      }),
    ).toEqual({ due_reason: "reminder", came_due_on: "2026-10-19" });
  });

  it("never dates a reply you owe by your own time away", () => {
    // You wrote on Oct 9. Your out-of-office answered their question, and a
    // sort from before auto-replies were left out saved it as a wait until
    // Oct 20.
    expect(
      standing({
        last_outbound_at: "2026-10-09T15:00:00Z",
        last_inbound_at: "2026-10-12T15:00:00Z",
        needs_reply: true,
        wait_until: "2026-10-20",
        wait_reason: "out_of_office",
        wait_based_on: "2026-10-12T15:00:05Z",
        wait_from_own_auto_reply: true,
      }),
    ).toEqual({ due_reason: "request", came_due_on: "2026-10-12" });
  });

  it("calls the reminder after their time away a follow-up, not a planned date", () => {
    // You wrote Oct 2; they were away until Monday, Oct 12.
    expect(
      standing({
        last_outbound_at: "2026-10-02T15:00:00Z",
        human_outbound_count: 1,
        wait_until: "2026-10-12",
        wait_reason: "out_of_office",
        wait_based_on: "2026-10-02T15:00:05Z",
        resume_due: "2026-10-12",
      }),
    ).toEqual({ due_reason: "nudge", came_due_on: "2026-10-15" });
  });

  it("says who set a follow-up's date", () => {
    // You wrote last, then picked a reminder date.
    expect(
      standing({
        last_outbound_at: "2026-10-09T15:00:00Z",
        human_outbound_count: 1,
        snoozed_at: "2026-10-10T15:00:00Z",
        snoozed_until: "2026-10-21",
      }),
    ).toEqual({ due_reason: "reminder", came_due_on: "2026-10-21" });
    // A planned reach-out.
    expect(standing({ resume_due: "2026-10-20" })).toEqual({
      due_reason: "planned",
      came_due_on: "2026-10-20",
    });
    // Motion's own rhythm: follow-up 2 of 3.
    expect(
      standing({
        last_outbound_at: "2026-10-09T15:00:00Z",
        human_outbound_count: 2,
      }),
    ).toEqual({ due_reason: "nudge", came_due_on: "2026-10-20" });
  });

  it("brings a follow-up back as your reminder when a snooze held it past its date", () => {
    // Follow-up 2 of 3 came due Oct 20, but a snooze set before you wrote ran to Oct 21.
    const held = {
      last_outbound_at: "2026-10-09T15:00:00Z",
      human_outbound_count: 2,
      snoozed_at: "2026-10-05T15:00:00Z",
    };
    expect(standing({ ...held, snoozed_until: "2026-10-21" })).toEqual({
      due_reason: "reminder",
      came_due_on: "2026-10-21",
    });
    // A snooze that ended before it came due changes nothing.
    expect(standing({ ...held, snoozed_until: "2026-10-12" })).toEqual({
      due_reason: "nudge",
      came_due_on: "2026-10-20",
    });
  });

  it("doesn't count a snooze that hasn't ended", () => {
    // Their email on Oct 19 broke a snooze that ran to Oct 30, so the planned
    // date that came due on Oct 10 stands.
    expect(
      standing({
        last_inbound_at: "2026-10-19T18:02:00Z",
        resume_due: "2026-10-10",
        snoozed_at: "2026-10-01T15:00:00Z",
        snoozed_until: "2026-10-30",
      }),
    ).toEqual({ due_reason: "planned", came_due_on: "2026-10-10" });
  });

  it("marks a new email Motion hasn't sorted as unsorted", () => {
    expect(
      standing({
        ai_status: "pending",
        needs_reply: null,
        followup_needed: null,
        last_inbound_at: "2026-10-21T13:00:00Z",
      }),
    ).toEqual({ due_reason: "unsorted", came_due_on: "2026-10-21" });
  });

  it("leaves out what isn't due", () => {
    const snoozed = derive({
      last_inbound_at: "2026-10-19T18:02:00Z",
      needs_reply: true,
      snoozed_at: "2026-10-20T15:00:00Z",
      snoozed_until: "2026-10-30",
    });
    expect(snoozed.followup.state).toBe("scheduled");
    expect(snoozed.standing).toBeNull();

    // They wrote on Oct 5; you answered on Oct 9 and Motion hasn't checked yet.
    const youWroteLast = derive({
      last_inbound_at: "2026-10-05T15:00:00Z",
      last_outbound_at: "2026-10-09T15:00:00Z",
      human_outbound_count: 1,
      ai_status: "pending",
      followup_needed: null,
    });
    expect(youWroteLast.followup.state).toBe("needs_review");
    expect(youWroteLast.standing).toBeNull();

    const closed = derive({
      last_inbound_at: "2026-10-19T18:02:00Z",
      needs_reply: true,
      closed_at: "2026-10-20T15:00:00Z",
    });
    expect(closed.followup.state).toBe("closed");
    expect(closed.standing).toBeNull();
  });
});

describe("what counts as current", () => {
  it("counts two weeks as current", () => {
    expect(isCurrent({ came_due_on: "2026-10-07" }, TODAY)).toBe(true);
    expect(isCurrent({ came_due_on: "2026-10-06" }, TODAY)).toBe(false);
  });
});

const STATE = {
  your_move: "your_move",
  follow_up: "waiting",
  coming_up: "scheduled",
  needs_review: "needs_review",
} as const;

/** The least a Today row needs to be sorted: where it sits and, if it has one, its standing. */
const row = (
  id: string,
  bucket: TodayRow["bucket"],
  over: Partial<TodayRow> = {},
): TodayRow => ({
  id,
  kind: "conversation",
  title: id,
  state: bucket ? STATE[bucket] : "none",
  bucket,
  due_on: null,
  nudge_number: 0,
  reason: "test",
  ...over,
});
/** A row that has come due: where it sits, why, and the day it came due. */
const owed = (
  id: string,
  bucket: TodayRow["bucket"],
  due_reason: DueReason,
  came_due_on: string,
) => row(id, bucket, { due_reason, came_due_on });
const ids = (list: TodayRow[]) => list.map((r) => r.id);

describe("what comes first", () => {
  it("puts what's current first, in Home's order", () => {
    const rows = [
      owed("old", "your_move", "request", "2026-02-27"),
      owed("nudge", "follow_up", "nudge", "2026-10-15"),
      owed("ask", "your_move", "request", "2026-10-19"),
      owed("mine", "follow_up", "reminder", "2026-10-20"),
      owed("new", "needs_review", "unsorted", "2026-10-21"),
      row("soon", "coming_up", { due_on: "2026-10-25" }),
      row("review", "needs_review", { activity_at: "2026-10-20T15:00:00.000Z" }),
    ];
    expect(ids(rows.sort(compareObligations(TODAY)))).toEqual([
      "ask",
      "new",
      "mine",
      "nudge",
      "old",
      "soon",
      "review",
    ]);
  });

  it("orders the reasons: request, unsorted, reminder, planned, nudge", () => {
    // The same day for all, so only the reason decides. The ids are the reasons,
    // and their alphabetical order differs from the one expected.
    const rows = (
      ["nudge", "planned", "reminder", "unsorted", "request"] as const
    ).map((reason) => owed(reason, "your_move", reason, "2026-10-19"));
    expect(ids(rows.sort(compareObligations(TODAY)))).toEqual([
      "request",
      "unsorted",
      "reminder",
      "planned",
      "nudge",
    ]);
  });

  it("puts the one waiting longest first, then breaks ties by title and id", () => {
    const ask = (id: string, day: string, title = id) => ({
      ...owed(id, "your_move", "request", day),
      title,
    });
    const rows = [
      ask("late", "2026-10-19"),
      ask("early", "2026-10-12"),
      ask("tie-2", "2026-10-19", "Cy"),
      ask("tie-1", "2026-10-19", "Cy"),
      ask("tie-0", "2026-10-19", "Al"),
    ];
    expect(ids(rows.sort(compareObligations(TODAY)))).toEqual([
      "early",
      "tie-0",
      "tie-1",
      "tie-2",
      "late",
    ]);
  });

  it("puts the latest old item first", () => {
    const rows = [
      owed("feb", "your_move", "request", "2026-02-27"),
      owed("jul", "your_move", "request", "2026-07-10"),
    ];
    expect(ids(rows.sort(compareObligations(TODAY)))).toEqual(["jul", "feb"]);
  });

  it("orders the quieter rows: coming up by date, other reviews newest first, the rest by title", () => {
    const rows = [
      row("zed", null),
      row("review-old", "needs_review", {
        activity_at: "2026-10-18T15:00:00.000Z",
      }),
      row("up-late", "coming_up", { due_on: "2026-10-25" }),
      row("ann", null),
      row("review-new", "needs_review", {
        activity_at: "2026-10-20T15:00:00.000Z",
      }),
      row("up-soon", "coming_up", { due_on: "2026-10-23" }),
    ];
    expect(ids(rows.sort(compareObligations(TODAY)))).toEqual([
      "up-soon",
      "up-late",
      "review-new",
      "review-old",
      "ann",
      "zed",
    ]);
  });
});

describe("the order of Today's lists", () => {
  /** A reply they are waiting on: due the day after they wrote, as followups.ts dates it. */
  const reply = (id: string, wrote: string, due: string) =>
    row(id, "your_move", {
      due_reason: "request",
      came_due_on: wrote,
      due_on: due,
    });

  it("leads Replies with the last two weeks, longest waiting first, then the older ones newest first", () => {
    const rows = [
      reply("280 days", "2026-01-14", "2026-01-15"),
      reply("51 days", "2026-08-31", "2026-09-01"),
      reply("9 days", "2026-10-12", "2026-10-13"),
      reply("12 days", "2026-10-09", "2026-10-12"),
    ];
    expect(ids(rows.sort(compareTodayRows(TODAY)))).toEqual([
      "12 days",
      "9 days",
      "51 days",
      "280 days",
    ]);
  });

  it("orders Due today the same way, a reminder before a follow-up", () => {
    const due = (id: string, reason: DueReason, on: string) =>
      row(id, "follow_up", { due_reason: reason, came_due_on: on, due_on: on });
    const rows = [
      due("nudge, 60 days", "nudge", "2026-08-22"),
      due("nudge, 10 days", "nudge", "2026-10-11"),
      due("nudge, 40 days", "nudge", "2026-09-11"),
      due("reminder, 3 days", "reminder", "2026-10-18"),
    ];
    expect(ids(rows.sort(compareTodayRows(TODAY)))).toEqual([
      "reminder, 3 days",
      "nudge, 10 days",
      "nudge, 40 days",
      "nudge, 60 days",
    ]);
  });

  it("keeps the lists apart, and Upcoming soonest first", () => {
    const rows = [
      row("not contacted", null),
      row("review", "needs_review", { activity_at: "2026-10-20T15:00:00.000Z" }),
      row("later", "coming_up", { due_on: "2026-10-30" }),
      owed("due", "follow_up", "nudge", "2026-10-20"),
      row("sooner", "coming_up", { due_on: "2026-10-23" }),
      owed("reply", "your_move", "request", "2026-10-20"),
    ];
    expect(ids(rows.sort(compareTodayRows(TODAY)))).toEqual([
      "reply",
      "due",
      "sooner",
      "later",
      "review",
      "not contacted",
    ]);
  });

  it("keeps review newest first, whatever day each came due", () => {
    const rows = [
      row("older", "needs_review", {
        due_reason: "unsorted",
        came_due_on: "2026-10-12",
        activity_at: "2026-10-12T15:00:00.000Z",
      }),
      row("newest", "needs_review", {
        due_reason: "unsorted",
        came_due_on: "2026-10-20",
        activity_at: "2026-10-20T15:00:00.000Z",
      }),
      row("wrote last", "needs_review", { activity_at: "2026-10-16T15:00:00.000Z" }),
    ];
    expect(ids(rows.sort(compareTodayRows(TODAY)))).toEqual([
      "newest",
      "wrote last",
      "older",
    ]);
  });

  it("keeps Not contacted yet by priority", () => {
    const rows = [
      row("none", null),
      row("explore", null, { priority: "explore" }),
      row("top", null, { priority: "top10" }),
      row("medium", null, { priority: "medium" }),
      row("high", null, { priority: "high" }),
    ];
    expect(ids(rows.sort(compareTodayRows(TODAY)))).toEqual([
      "top",
      "high",
      "medium",
      "explore",
      "none",
    ]);
  });

  it("settles a tie by title, then id", () => {
    const same = (id: string, title: string) =>
      row(id, "your_move", {
        title,
        due_reason: "request",
        came_due_on: "2026-10-19",
      });
    const rows = [same("b", "Zed"), same("c", "Amy"), same("a", "Zed")];
    expect(ids(rows.sort(compareTodayRows(TODAY)))).toEqual(["c", "a", "b"]);
  });
});

describe("what Home picks", () => {
  it("picks the current ones and counts the older reminders", () => {
    const rows = [
      owed("feb", "your_move", "request", "2026-02-27"),
      owed("mine", "follow_up", "reminder", "2026-10-20"),
      owed("stale", "needs_review", "unsorted", "2026-09-01"),
      owed("ask", "your_move", "request", "2026-10-19"),
      owed("jun", "follow_up", "nudge", "2026-06-02"),
      row("soon", "coming_up", { due_on: "2026-10-25" }),
      owed("new", "needs_review", "unsorted", "2026-10-21"),
      row("bare", "your_move"),
    ];
    const before = ids(rows);
    const picked = selectHomeFollowUps(rows, TODAY);
    // Three current, in Home's order. Two older reminders; the older unsorted
    // email isn't one, and neither is a row with no standing.
    expect(ids(picked.current)).toEqual(["ask", "new", "mine"]);
    expect(picked.older).toBe(2);
    // Picking leaves the caller's rows as they were.
    expect(ids(rows)).toEqual(before);
  });
});
