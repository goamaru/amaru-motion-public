import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BriefingData, HomeFollowUp } from "@/lib/briefing";
import type { DueReason } from "@/lib/crm/obligations";
import { buildAttention, deadlineKey, openTarget, type AttentionItem, type AttentionTarget } from "@/lib/home/attention";

type Task = BriefingData["tasks"]["items"][number];
type Hold = BriefingData["holds"]["items"][number];

// The fixture day is Wednesday, Oct 21, 2026 in New York (EDT, UTC-4), at 9:20 AM.
// Every instant carries its own Z, so the zone the tests run in must never matter:
// the whole file runs on a machine set to Auckland to prove it.
const NOW = new Date("2026-10-21T13:20:00Z");

const machineZone = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "Pacific/Auckland";
});

afterAll(() => {
  if (machineZone === undefined) delete process.env.TZ;
  else process.env.TZ = machineZone;
});

/** A loaded briefing with nothing in it; each test adds what it is about. */
function briefing(
  parts: { tasks?: Task[]; holds?: Hold[]; followUps?: HomeFollowUp[]; failed?: BriefingData["failed"] } = {}
): BriefingData {
  const { tasks = [], holds = [], followUps, failed = [] } = parts;
  return {
    greeting: "Good morning",
    date: "Wednesday, October 21",
    timeZone: "America/New_York",
    todayKey: "2026-10-21",
    failed,
    calendar: { total: 0, events: [] },
    emails: { unread: 0, items: [] },
    tasks: { total: tasks.length, unscheduledCount: 0, items: tasks },
    holds: { pending: holds.length, items: holds },
    ...(followUps && { followUps: { counts: {}, items: followUps, older: 0 } }),
  };
}

const task = (id: string, deadline: string | null, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  priority: 2,
  deadline,
  estimatedMinutes: null,
  status: "pending",
  ...extra,
});

const hold = (id: string, expiresAt: string | null, extra: Partial<Hold> = {}): Hold => ({
  id,
  prospectName: `Prospect ${id}`,
  expiresAt,
  status: "pending",
  ...extra,
});

/** The follow-up row the briefing builds for the Dana thread. */
const dana: HomeFollowUp = {
  id: "c1",
  title: "Spring pilot",
  reason: "They wrote last",
  due_on: "2026-10-20",
  bucket: "your_move",
  kind: "conversation",
  dueReason: "request",
  cameDueOn: "2026-10-19",
  wroteOn: "2026-10-19",
  youWroteOn: null,
  summary: "Dana needs pricing for 40 students",
  threadId: "t1",
  people: [{ id: "p1", name: "Dana Whitfield" }],
};

/** A CRM follow-up that is not an email conversation, so there is no thread to open. */
const marcus: HomeFollowUp = {
  id: "c2",
  title: "Proposal",
  reason: "No reply since the intro",
  due_on: "2026-10-18",
  bucket: "follow_up",
  kind: "conversation",
  dueReason: "nudge",
  cameDueOn: "2026-10-18",
  wroteOn: null,
  youWroteOn: null,
  summary: null,
  threadId: null,
  people: [{ id: "p2", name: "Marcus Bell" }],
};

/** Dana's row with something changed, under a new id. */
const crm = (extra: Partial<HomeFollowUp>): HomeFollowUp => ({ ...dana, id: "x", ...extra });

/** A follow-up that came due on `day`, under Dana's name: a reminder you picked, a date you planned, or a nudge. */
const followUp = (
  dueReason: Exclude<DueReason, "request" | "unsorted">,
  day: string,
  extra: Partial<HomeFollowUp> = {}
): HomeFollowUp => crm({ bucket: "follow_up", dueReason, due_on: day, cameDueOn: day, wroteOn: null, ...extra });

/** What a list drew: each card's key beside one of its fields. */
const keysAnd = <K extends keyof AttentionItem>(items: AttentionItem[], field: K) =>
  items.map((item) => [item.key, item[field]]);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe("deadlineKey", () => {
  it("reads a midnight-UTC deadline as that date", () => {
    // KITT saves "due Oct 22" as midnight UTC, which is still the evening of the 21st in New York.
    expect(deadlineKey("2026-10-22T00:00:00.000Z", "America/New_York")).toBe("2026-10-22");
    expect(deadlineKey("2026-10-22T03:30:00.000Z", "America/New_York")).toBe("2026-10-21");
  });

  it("keeps that date in every zone, however the midnight is written", () => {
    for (const zone of ["America/Los_Angeles", "UTC", "Asia/Tokyo", "Pacific/Auckland"]) {
      for (const iso of ["2026-10-22T00:00:00.000Z", "2026-10-22T00:00:00Z", "2026-10-22T00:00:00+00:00", "2026-10-22"]) {
        expect(deadlineKey(iso, zone)).toBe("2026-10-22");
      }
    }
  });

  it("reads any other moment as the day it falls on in the zone", () => {
    // 03:30Z is 8:30 PM the evening before in Los Angeles and 12:30 PM the same day in Tokyo.
    expect(deadlineKey("2026-10-22T03:30:00.000Z", "America/Los_Angeles")).toBe("2026-10-21");
    expect(deadlineKey("2026-10-22T03:30:00.000Z", "Asia/Tokyo")).toBe("2026-10-22");
    expect(deadlineKey("2026-10-22T00:00:01.000Z", "America/New_York")).toBe("2026-10-21");
  });
});

describe("buildAttention", () => {
  describe("tasks", () => {
    it("puts overdue and today's tasks in attention and the rest in later", () => {
      const { items, later } = buildAttention(
        briefing({
          tasks: [
            task("overdue", "2026-10-19T00:00:00.000Z"),
            task("noon", "2026-10-21T16:00:00.000Z"),
            task("today", "2026-10-21T00:00:00.000Z"),
            task("monday", "2026-10-26T00:00:00.000Z"),
            task("someday", null),
          ],
        }),
        NOW
      );

      expect(keysAnd(items, "chip")).toEqual([
        ["task-overdue", { text: "Overdue · 2 days", tone: "urgent" }],
        ["task-noon", { text: "Due at 12:00 PM", tone: "due" }],
        ["task-today", { text: "Due today", tone: "due" }],
      ]);
      expect(later.map(({ key, when }) => [key, when])).toEqual([
        ["task-monday", "Due Mon, Oct 26"],
        ["task-someday", null],
      ]);
    });

    it("draws a task as a card that opens that task", () => {
      const { items } = buildAttention(
        briefing({
          tasks: [
            task("t9", "2026-10-21T00:00:00.000Z", { title: "Finish the workshop outline", estimatedMinutes: 45 }),
            task("t10", "2026-10-21T00:00:00.000Z"),
          ],
        }),
        NOW
      );

      expect(items[0]).toEqual({
        key: "task-t9",
        kind: "task",
        group: "tasks",
        label: "Task",
        title: "Finish the workshop outline",
        detail: "45 min",
        why: null,
        chip: { text: "Due today", tone: "due" },
        target: { type: "task", id: "t9" },
        person: null,
        task: { id: "t9", status: "pending" },
        actions: null,
        email: null,
      });
      expect(items[1].detail).toBeNull();
    });

    it("says 1 day, not 1 days", () => {
      const { items } = buildAttention(briefing({ tasks: [task("late", "2026-10-20T00:00:00.000Z")] }), NOW);

      expect(items[0].chip).toEqual({ text: "Overdue · 1 day", tone: "urgent" });
    });

    it("lists overdue tasks oldest first, then today's, keeping the briefing's order within a day", () => {
      const { items } = buildAttention(
        briefing({
          tasks: [
            task("today-b", "2026-10-21T00:00:00.000Z"),
            task("late-1", "2026-10-20T00:00:00.000Z"),
            task("late-5", "2026-10-16T00:00:00.000Z"),
            task("today-a", "2026-10-21T18:00:00.000Z"),
          ],
        }),
        NOW
      );

      expect(items.map((item) => item.key)).toEqual(["task-late-5", "task-late-1", "task-today-b", "task-today-a"]);
    });

    it.each([
      // New York springs forward on Mar 8 and Auckland (where these tests run) on Sep 27, so each
      // pair of midnights is only 47 hours apart in that zone.
      ["New York", "2026-03-07", "2026-03-09"],
      ["the machine's own zone", "2026-09-26", "2026-09-28"],
    ])("counts calendar days across a clock change in %s, not 24-hour blocks", (_zone, due, today) => {
      const data = { ...briefing({ tasks: [task("spring", `${due}T00:00:00.000Z`)] }), todayKey: today };

      expect(buildAttention(data, new Date(`${today}T13:00:00Z`)).items[0].chip).toEqual({
        text: "Overdue · 2 days",
        tone: "urgent",
      });
    });

    it("reads a task's day and time in the user's zone", () => {
      // Los Angeles is on PDT (UTC-7): 03:30Z on the 22nd is 8:30 PM on the 21st.
      const data = {
        ...briefing({ tasks: [task("evening", "2026-10-22T03:30:00.000Z")] }),
        timeZone: "America/Los_Angeles",
      };

      expect(buildAttention(data, NOW).items[0].chip).toEqual({ text: "Due at 8:30 PM", tone: "due" });
    });
  });

  describe("holds", () => {
    it("asks about holds that expire within a day", () => {
      const { items, later } = buildAttention(
        briefing({
          holds: [
            hold("today", "2026-10-21T15:00:00Z"),
            hold("tomorrow", "2026-10-22T12:00:00Z"),
            hold("saturday", "2026-10-24T15:00:00Z"),
          ],
        }),
        NOW
      );

      expect(keysAnd(items, "chip")).toEqual([
        ["hold-today", { text: "Expires at 11:00 AM", tone: "urgent" }],
        ["hold-tomorrow", { text: "Expires tomorrow at 8:00 AM", tone: "due" }],
      ]);
      expect(later.map(({ key, when }) => [key, when])).toEqual([["hold-saturday", "Expires Sat, Oct 24"]]);
    });

    it("draws a hold as a card that opens that hold", () => {
      const { items } = buildAttention(
        briefing({ holds: [hold("h1", "2026-10-21T15:00:00Z", { prospectName: "Eastgate Workforce" })] }),
        NOW
      );

      expect(items).toEqual([
        {
          key: "hold-h1",
          kind: "hold",
          group: "holds",
          label: "Scheduling hold",
          title: "Hold for Eastgate Workforce",
          detail: "Confirm the time or release it.",
          why: null,
          chip: { text: "Expires at 11:00 AM", tone: "urgent" },
          target: { type: "hold", id: "h1" },
          person: null,
          task: null,
          actions: null,
          email: null,
        },
      ]);
    });

    it("takes a hold up to exactly a day away, and no further", () => {
      const day = 24 * 60 * 60 * 1000;
      const { items, later } = buildAttention(
        briefing({
          holds: [
            hold("limit", new Date(NOW.getTime() + day).toISOString()),
            hold("over", new Date(NOW.getTime() + day + 1).toISOString()),
          ],
        }),
        NOW
      );

      expect(items.map((item) => item.key)).toEqual(["hold-limit"]);
      expect(later.map((item) => item.key)).toEqual(["hold-over"]);
    });

    it("says so when a pending hold is already past its expiry time", () => {
      const { items } = buildAttention(
        briefing({ holds: [hold("last-week", "2026-10-14T15:00:00Z"), hold("this-instant", NOW.toISOString())] }),
        NOW
      );

      expect(keysAnd(items, "chip")).toEqual([
        ["hold-last-week", { text: "Past its expiry time", tone: "urgent" }],
        ["hold-this-instant", { text: "Past its expiry time", tone: "urgent" }],
      ]);
    });

    it("calls an expiry just past midnight tomorrow's, though it is an hour away", () => {
      // 11:30 PM in New York, with a hold running out at 12:30 AM.
      const lateNight = new Date("2026-10-22T03:30:00Z");
      const { items } = buildAttention(briefing({ holds: [hold("past-midnight", "2026-10-22T04:30:00Z")] }), lateNight);

      expect(items[0].chip).toEqual({ text: "Expires tomorrow at 12:30 AM", tone: "due" });
    });

    it("reads today off the clock, so an old briefing never calls this morning's hold tomorrow's", () => {
      // The briefing still says it is the 21st; the clock reads 7:00 AM on the 22nd.
      const nextMorning = new Date("2026-10-22T11:00:00Z");
      const { items } = buildAttention(briefing({ holds: [hold("eight", "2026-10-22T12:00:00Z")] }), nextMorning);

      expect(items[0].chip).toEqual({ text: "Expires at 8:00 AM", tone: "urgent" });
    });

    it("lists holds soonest expiry first, an expired one ahead of the rest", () => {
      const { items } = buildAttention(
        briefing({
          holds: [
            hold("evening", "2026-10-21T22:00:00Z"),
            hold("expired", "2026-10-20T20:00:00Z"),
            hold("morning", "2026-10-21T15:00:00Z"),
          ],
        }),
        NOW
      );

      expect(items.map((item) => item.key)).toEqual(["hold-expired", "hold-morning", "hold-evening"]);
    });

    it("leaves out a hold that is no longer pending", () => {
      const done = ["confirmed", "released", "expired"].map((status) => hold(status, "2026-10-21T15:00:00Z", { status }));

      expect(buildAttention(briefing({ holds: done }), NOW)).toEqual({ items: [], later: [] });
    });

    it("keeps a pending hold with no expiry time in later, with no date", () => {
      const { items, later } = buildAttention(briefing({ holds: [hold("open", null)] }), NOW);

      expect(items).toEqual([]);
      expect(later).toEqual([
        { key: "hold-open", title: "Hold for Prospect open", when: null, target: { type: "hold", id: "open" } },
      ]);
    });
  });

  describe("CRM", () => {
    it("opens the exact email for a CRM reply", () => {
      const { items } = buildAttention(briefing({ followUps: [dana, marcus] }), NOW);

      expect(items).toEqual([
        {
          key: "crm-c1",
          kind: "reply",
          group: "requests",
          label: "Dana Whitfield · Spring pilot",
          title: "Reply to Dana",
          detail: "Dana needs pricing for 40 students",
          why: "They wrote on Mon, Oct 19.",
          chip: { text: "Waiting on you · 1 day", tone: "due" },
          target: { type: "thread", threadId: "t1" },
          person: { id: "p1", name: "Dana Whitfield" },
          task: null,
          // What the CRM's buttons read of the row, so a press here does what it does on Today's card.
          actions: {
            id: "c1",
            kind: "conversation",
            title: "Spring pilot",
            channel: "email",
            external_id: "t1",
            bucket: "your_move",
            not_sorted: false,
            last_inbound_at: "2026-10-19",
            replied_at: null,
            reminder_if_replied: null,
            deal_id: null,
            people: [{ id: "p1", name: "Dana Whitfield" }],
          },
          // Reply answers the email on the card.
          email: { threadId: "t1", lastMessageAt: null, repliedAt: null, people: [{ id: "p1", name: "Dana Whitfield" }] },
        },
        {
          key: "crm-c2",
          kind: "follow_up",
          group: "follow_ups",
          label: "Marcus Bell · Proposal",
          title: "Follow up with Marcus",
          detail: null,
          why: "No reply since the intro.",
          chip: { text: "Overdue · 3 days", tone: "urgent" },
          target: { type: "person", id: "p2" },
          person: { id: "p2", name: "Marcus Bell" },
          task: null,
          actions: {
            id: "c2",
            kind: "conversation",
            title: "Proposal",
            bucket: "follow_up",
            not_sorted: false,
            last_inbound_at: null,
            replied_at: null,
            reminder_if_replied: null,
            deal_id: null,
            people: [{ id: "p2", name: "Marcus Bell" }],
          },
          email: null,
        },
      ]);
    });

    it("hands a card what the server says of its row: the channel, its sorting, its deal and its next reminder", () => {
      const { items } = buildAttention(
        briefing({
          followUps: [
            crm({ channel: "email", notSorted: true, dealId: "deal-9", reminderIfReplied: "2026-10-27", repliedAt: null }),
            crm({ id: "li", channel: "linkedin", threadId: null, notSorted: false, dealId: null, reminderIfReplied: null }),
          ],
        }),
        NOW
      );

      expect(items.map((item) => item.actions)).toEqual([
        expect.objectContaining({ id: "x", channel: "email", external_id: "t1", not_sorted: true, deal_id: "deal-9", reminder_if_replied: "2026-10-27" }),
        expect.objectContaining({ id: "li", channel: "linkedin", not_sorted: false, deal_id: null, reminder_if_replied: null }),
      ]);
      expect(items[1].actions?.external_id).toBeUndefined();
    });

    it("says whose word is last by the days it already has", () => {
      // They wrote and he hasn't since; he wrote last; he replied, by the moment or, from an older server, by the day.
      const rows = [
        crm({ id: "theirs", wroteOn: "2026-10-19", youWroteOn: null, repliedAt: null }),
        crm({ id: "his", wroteOn: "2026-10-12", youWroteOn: "2026-10-14", repliedAt: "2026-10-14T15:00:00.000Z" }),
        crm({ id: "his-by-day", wroteOn: "2026-10-12", youWroteOn: "2026-10-14" }),
        crm({ id: "never-wrote", wroteOn: null, youWroteOn: null }),
      ];
      const { items } = buildAttention(briefing({ followUps: rows }), NOW);

      expect(items.map((item) => [item.actions?.id, Boolean(item.actions?.last_inbound_at), Boolean(item.actions?.replied_at)])).toEqual([
        ["theirs", true, false],
        ["his", true, true],
        ["his-by-day", true, true],
        ["never-wrote", false, false],
      ]);
    });

    it("draws a row from a server that knows nothing of the buttons, with what the row itself says", () => {
      // A page open across a deploy: no channel, no sorting. An email thread is an email; an unsorted email says so by its reason.
      const { items } = buildAttention(
        briefing({
          followUps: [
            crm({ id: "sorted" }),
            crm({ id: "unsorted", bucket: "needs_review", dueReason: "unsorted" }),
            crm({ id: "no-thread", threadId: null }),
          ],
        }),
        NOW
      );

      expect(items.map((item) => [item.actions?.id, item.actions?.channel, item.actions?.not_sorted])).toEqual([
        ["sorted", "email", false],
        ["unsorted", "email", true],
        ["no-thread", undefined, false],
      ]);
    });

    // Reply answers the email on the card as Today's does, so the card carries what Today's box reads: the thread, when
    // its newest message came, when you last wrote, and everyone it is with.
    it("carries what Reply needs on every card with an email, and nothing on one without", () => {
      const thread = {
        threadId: "t7",
        lastMessageAt: "2026-10-20T14:05:00.000Z",
        repliedAt: "2026-10-16T13:00:00.000Z",
        people: [{ id: "p1", name: "Whitfield, Dana" }, { id: "p4", name: "Bo Chen" }],
      };
      const { items } = buildAttention(
        briefing({
          followUps: [
            crm({ id: "reply", ...thread }),
            crm({ id: "new", bucket: "needs_review", dueReason: "unsorted", ...thread }),
            followUp("nudge", "2026-10-18", { id: "nudge", ...thread }),
            followUp("reminder", "2026-10-21", { id: "reminder", ...thread }),
            // No thread: LinkedIn, or a meeting recap.
            followUp("reminder", "2026-10-21", { id: "linkedin", threadId: null }),
            // From a server before Home could reply: the moments read as unknown.
            crm({ id: "older", threadId: "t8", lastMessageAt: undefined, repliedAt: undefined }),
          ],
        }),
        NOW
      );

      expect(items.map((item) => [item.title, item.email])).toEqual([
        ["Reply to Dana", thread],
        ["New email from Dana", thread],
        ["Reply to Dana", { threadId: "t8", lastMessageAt: null, repliedAt: null, people: dana.people }],
        ["Follow up with Dana", thread],
        ["Follow up with Dana", null],
        ["Follow up with Dana", thread],
      ]);
    });

    it("says why each CRM card is there", () => {
      const priya = [{ id: "p3", name: "Priya Shah" }];
      const rows = [
        crm({ id: "monday", wroteOn: "2026-10-19" }),
        crm({ id: "today", wroteOn: "2026-10-21", cameDueOn: "2026-10-21", due_on: "2026-10-22" }),
        crm({
          id: "unsorted",
          bucket: "needs_review",
          dueReason: "unsorted",
          reason: "Response needed has not been confirmed",
          due_on: null,
          cameDueOn: "2026-10-21",
          wroteOn: "2026-10-21",
          people: priya,
        }),
        followUp("reminder", "2026-10-21", { id: "reminder" }),
        followUp("planned", "2026-10-20", { id: "planned" }),
        followUp("nudge", "2026-10-18", { id: "nudge", youWroteOn: "2026-10-13", reason: "Follow-up 2 of 3" }),
      ];
      const { items } = buildAttention(briefing({ followUps: rows }), NOW);

      expect(items.map(({ key, title, why, chip }) => [key, title, why, chip])).toEqual([
        ["crm-monday", "Reply to Dana", "They wrote on Mon, Oct 19.", { text: "Waiting on you · 1 day", tone: "due" }],
        ["crm-today", "Reply to Dana", "They wrote today.", { text: "Waiting on you", tone: "due" }],
        [
          "crm-unsorted",
          "New email from Priya",
          "New email today. Motion hasn't checked yet whether it needs a reply.",
          { text: "Not sorted yet", tone: "neutral" },
        ],
        ["crm-reminder", "Follow up with Dana", "You asked to be reminded today.", { text: "Due today", tone: "due" }],
        ["crm-planned", "Follow up with Dana", "Planned to reconnect yesterday.", { text: "Overdue · 1 day", tone: "urgent" }],
        [
          "crm-nudge",
          "Follow up with Dana",
          "No reply since you wrote on Tue, Oct 13. Follow-up 2 of 3.",
          { text: "Overdue · 3 days", tone: "urgent" },
        ],
      ]);
    });

    it("leaves the reason out, or shortens it, when the day it needs is missing or unreadable", () => {
      const rows = [
        crm({ id: "no-day", wroteOn: null }),
        crm({ id: "bad-day", wroteOn: "last week" }),
        crm({ id: "unsorted", bucket: "needs_review", dueReason: "unsorted", wroteOn: null }),
        followUp("reminder", "soon", { id: "reminder" }),
        followUp("planned", "soon", { id: "planned" }),
        followUp("nudge", "2026-10-18", { id: "quiet", youWroteOn: null, reason: "Check in after a quiet spell" }),
        followUp("nudge", "2026-10-18", { id: "garbled", youWroteOn: "never", reason: "Follow-up 1 of 3" }),
      ];
      const { items } = buildAttention(briefing({ followUps: rows }), NOW);

      expect(items.map(({ key, why }) => [key, why])).toEqual([
        ["crm-no-day", null],
        ["crm-bad-day", null],
        ["crm-unsorted", null],
        ["crm-reminder", null],
        ["crm-planned", null],
        ["crm-quiet", "Check in after a quiet spell."],
        ["crm-garbled", "Follow-up 1 of 3."],
      ]);
    });

    it("titles a card by its bucket: Reply to, New email from, Follow up with", () => {
      const rows = [
        crm({ id: "a", bucket: "your_move", dueReason: "request" }),
        crm({ id: "b", bucket: "needs_review", dueReason: "unsorted" }),
        followUp("nudge", "2026-10-18", { id: "c" }),
      ];
      const { items } = buildAttention(briefing({ followUps: rows }), NOW);

      expect(items.map(({ kind, title }) => [kind, title])).toEqual([
        ["reply", "Reply to Dana"],
        ["reply", "New email from Dana"],
        ["follow_up", "Follow up with Dana"],
      ]);
    });

    it("calls a reply back from a snooze a reminder, still titled Reply to", () => {
      const back = crm({ bucket: "your_move", dueReason: "reminder", cameDueOn: "2026-10-21" });
      const [item] = buildAttention(briefing({ followUps: [back] }), NOW).items;

      expect([item.kind, item.title, item.group]).toEqual(["reply", "Reply to Dana", "reminders"]);
      expect(item.why).toBe("You asked to be reminded today.");
    });

    it("opens the exact thing", () => {
      const { items, later } = buildAttention(
        briefing({
          followUps: [
            crm({ id: "mail", threadId: "t1" }),
            crm({ id: "linkedin", threadId: null }),
            crm({ id: "blank", threadId: "" }),
            crm({ id: "nobody", threadId: null, people: [] }),
          ],
          holds: [hold("h1", "2026-10-21T15:00:00Z"), hold("h2", "2026-10-30T15:00:00Z")],
          tasks: [task("t1", "2026-10-21T00:00:00.000Z"), task("t2", "2026-10-26T00:00:00.000Z")],
        }),
        NOW
      );

      expect(items.map(({ key, target }) => [key, target])).toEqual([
        ["crm-mail", { type: "thread", threadId: "t1" }],
        ["crm-linkedin", { type: "person", id: "p1" }],
        ["crm-blank", { type: "person", id: "p1" }],
        ["crm-nobody", { type: "crm" }],
        ["hold-h1", { type: "hold", id: "h1" }],
        ["task-t1", { type: "task", id: "t1" }],
      ]);
      expect(later.map(({ key, target }) => [key, target])).toEqual([
        ["hold-h2", { type: "hold", id: "h2" }],
        ["task-t2", { type: "task", id: "t2" }],
      ]);
    });

    it("gives task cards what Mark done needs", () => {
      const { items } = buildAttention(
        briefing({
          followUps: [dana],
          holds: [hold("h1", "2026-10-21T15:00:00Z")],
          tasks: [task("t1", "2026-10-21T00:00:00.000Z", { status: "scheduled" })],
        }),
        NOW
      );

      expect(items.map((item) => [item.key, item.task])).toEqual([
        ["crm-c1", null],
        ["hold-h1", null],
        ["task-t1", { id: "t1", status: "scheduled" }],
      ]);
    });

    it("counts every current item", () => {
      const rows = Array.from({ length: 9 }, (_, i) => followUp("nudge", "2026-10-18", { id: `n${i}` }));
      const { items } = buildAttention(briefing({ followUps: rows }), NOW);

      expect(items.map((item) => item.group)).toEqual(Array(9).fill("follow_ups"));
    });

    it("names everyone on the thread in the label, and the first person in the title", () => {
      const people = [
        { id: "p1", name: "Dana Whitfield" },
        { id: "p3", name: "Sam Ortiz" },
      ];
      const { items } = buildAttention(briefing({ followUps: [crm({ people })] }), NOW);

      expect(items[0].label).toBe("Dana Whitfield & Sam Ortiz · Spring pilot");
      expect(items[0].title).toBe("Reply to Dana");
      expect(items[0].person).toEqual({ id: "p1", name: "Dana Whitfield" });
    });

    it("falls back to the subject when nobody is named", () => {
      const { items } = buildAttention(
        briefing({
          followUps: [
            crm({ people: [] }),
            crm({ id: "w", bucket: "needs_review", dueReason: "unsorted", people: [] }),
            followUp("nudge", "2026-10-18", { id: "y", people: [] }),
          ],
        }),
        NOW
      );

      expect(items.map(({ title, label, person }) => [title, label, person])).toEqual([
        ["Reply to Spring pilot", "Spring pilot", null],
        ["New email from Spring pilot", "Spring pilot", null],
        ["Follow up with Spring pilot", "Spring pilot", null],
      ]);
    });

    it("leaves the detail out when there is no summary, whether it is missing or empty", () => {
      const { items } = buildAttention(briefing({ followUps: [crm({ summary: null }), crm({ id: "y", summary: "" })] }), NOW);

      expect(items.map((item) => item.detail)).toEqual([null, null]);
    });

    it("shows a follow-up's reason once, in its why line, not again as its detail", () => {
      const quiet = followUp("nudge", "2026-10-18", { summary: null, youWroteOn: "2026-10-13", reason: "Follow-up 2 of 3" });
      const [item] = buildAttention(briefing({ followUps: [quiet] }), NOW).items;

      expect(item.detail).toBeNull();
      expect(item.why).toBe("No reply since you wrote on Tue, Oct 13. Follow-up 2 of 3.");
    });

    it("reads a meeting recap due on its own day as a follow-up whose why line is its reason", () => {
      // A meeting has no reach-out date, so the reason is all there is to say.
      const recap = followUp("nudge", "2026-10-20", {
        id: "recap",
        title: "Workshop planning",
        kind: "meeting",
        reason: "Suggested meeting recap",
        youWroteOn: null,
        summary: null,
        threadId: null,
        people: [{ id: "p3", name: "Sam Ortiz" }],
      });
      const [item] = buildAttention(briefing({ followUps: [recap] }), NOW).items;

      expect([item.kind, item.group, item.title, item.why]).toEqual([
        "follow_up",
        "follow_ups",
        "Follow up with Sam",
        "Suggested meeting recap.",
      ]);
      // Done closes the recap, not a conversation, and a recap has no channel.
      expect(item.actions).toMatchObject({ kind: "meeting", id: "recap" });
      expect(item.actions?.channel).toBeUndefined();
    });

    it("keeps an email's summary as the detail, apart from the why line", () => {
      const [item] = buildAttention(briefing({ followUps: [dana] }), NOW).items;

      expect(item.detail).toBe("Dana needs pricing for 40 students");
      expect(item.why).toBe("They wrote on Mon, Oct 19.");
    });

    // A reply someone is waiting on counts from the date it was due.
    it.each<[string, string | null, AttentionItem["chip"]]>([
      ["a reply with no date", null, { text: "Waiting on you", tone: "due" }],
      ["a reply due today", "2026-10-21", { text: "Waiting on you", tone: "due" }],
      ["a reply due later", "2026-10-23", { text: "Waiting on you", tone: "due" }],
      ["a reply waiting a day", "2026-10-20", { text: "Waiting on you · 1 day", tone: "due" }],
      ["a reply waiting since last month", "2026-09-30", { text: "Waiting on you · 21 days", tone: "due" }],
    ])("tags %s", (_name, due_on, chip) => {
      const { items } = buildAttention(briefing({ followUps: [crm({ due_on })] }), NOW);

      expect(items[0].chip).toEqual(chip);
    });

    // Everything else counts from the day it came due. CRM days are New York's, so one can be a day
    // ahead of the user's own (9 PM in Los Angeles is already tomorrow in New York).
    it.each<[string, HomeFollowUp, AttentionItem["chip"]]>([
      ["a reminder that came due today", followUp("reminder", "2026-10-21"), { text: "Due today", tone: "due" }],
      ["a planned date that came due yesterday", followUp("planned", "2026-10-20"), { text: "Overdue · 1 day", tone: "urgent" }],
      ["a follow-up that came due a week ago", followUp("nudge", "2026-10-14"), { text: "Overdue · 7 days", tone: "urgent" }],
      [
        "a follow-up a snooze held back, from the day the snooze ended",
        followUp("reminder", "2026-10-20", { due_on: "2026-10-14" }),
        { text: "Overdue · 1 day", tone: "urgent" },
      ],
      [
        "a reply that came back from a snooze, not as a reply someone is waiting on",
        crm({ bucket: "your_move", dueReason: "reminder", cameDueOn: "2026-10-21" }),
        { text: "Due today", tone: "due" },
      ],
      [
        "a follow-up that came due tomorrow by New York's calendar",
        followUp("nudge", "2026-10-22"),
        { text: "Due Thu, Oct 22", tone: "neutral" },
      ],
    ])("tags %s", (_name, row, chip) => {
      const { items } = buildAttention(briefing({ followUps: [row] }), NOW);

      expect(items[0].chip).toEqual(chip);
    });

    it("reads a due date it cannot understand as none", () => {
      const { items } = buildAttention(
        briefing({ followUps: [crm({ due_on: "soon" }), followUp("nudge", "soon", { id: "y" })] }),
        NOW
      );

      expect(items.map((item) => item.chip)).toEqual([{ text: "Waiting on you", tone: "due" }, null]);
    });
  });

  describe("the list as a whole", () => {
    it("orders replies, holds, tasks, then follow-ups, whatever order the CRM rows come in", () => {
      const { items } = buildAttention(
        briefing({
          followUps: [marcus, dana],
          tasks: [task("t1", "2026-10-21T00:00:00.000Z")],
          holds: [hold("h1", "2026-10-21T15:00:00Z")],
        }),
        NOW
      );

      expect(items.map((item) => item.group)).toEqual(["requests", "holds", "tasks", "follow_ups"]);
    });

    it("groups cards in Home's order", () => {
      const { items } = buildAttention(
        briefing({
          followUps: [
            dana,
            crm({ id: "u", bucket: "needs_review", dueReason: "unsorted" }),
            followUp("reminder", "2026-10-21", { id: "r" }),
            marcus,
          ],
          holds: [hold("h1", "2026-10-21T15:00:00Z")],
          tasks: [task("t1", "2026-10-21T00:00:00.000Z")],
        }),
        NOW
      );

      expect(items.map((item) => item.group)).toEqual([
        "requests",
        "requests",
        "holds",
        "tasks",
        "reminders",
        "follow_ups",
      ]);
    });

    it("keeps the briefing's order within a group", () => {
      const rows = [
        crm({ id: "r-z" }),
        followUp("nudge", "2026-10-18", { id: "f-z" }),
        crm({ id: "r-a" }),
        followUp("nudge", "2026-10-18", { id: "f-a" }),
        followUp("planned", "2026-10-18", { id: "p-1" }),
        crm({ id: "u-1", bucket: "needs_review", dueReason: "unsorted" }),
        followUp("reminder", "2026-10-20", { id: "m-1" }),
      ];
      const { items } = buildAttention(briefing({ followUps: rows }), NOW);

      // Requests and unsorted emails share a group, and so do reminders and planned dates.
      expect(items.map((item) => item.key)).toEqual([
        "crm-r-z",
        "crm-r-a",
        "crm-u-1",
        "crm-p-1",
        "crm-m-1",
        "crm-f-z",
        "crm-f-a",
      ]);
    });

    it("keys every card differently, even when a task, a hold and a CRM row share an id", () => {
      const { items } = buildAttention(
        briefing({
          followUps: [crm({ id: "7" })],
          tasks: [task("7", "2026-10-21T00:00:00.000Z")],
          holds: [hold("7", "2026-10-21T15:00:00Z")],
        }),
        NOW
      );

      expect(items.map((item) => item.key).sort()).toEqual(["crm-7", "hold-7", "task-7"]);
    });

    it("lists later holds ahead of later tasks, each soonest first and the undated last", () => {
      const { items, later } = buildAttention(
        briefing({
          holds: [hold("none", null), hold("far", "2026-10-30T15:00:00Z"), hold("near", "2026-10-24T15:00:00Z")],
          tasks: [
            task("none", null),
            task("far", "2026-11-02T00:00:00.000Z"),
            task("near", "2026-10-26T00:00:00.000Z"),
          ],
        }),
        NOW
      );

      expect(items).toEqual([]);
      expect(later).toEqual([
        { key: "hold-near", title: "Hold for Prospect near", when: "Expires Sat, Oct 24", target: { type: "hold", id: "near" } },
        { key: "hold-far", title: "Hold for Prospect far", when: "Expires Fri, Oct 30", target: { type: "hold", id: "far" } },
        { key: "hold-none", title: "Hold for Prospect none", when: null, target: { type: "hold", id: "none" } },
        { key: "task-near", title: "Task near", when: "Due Mon, Oct 26", target: { type: "task", id: "near" } },
        { key: "task-far", title: "Task far", when: "Due Mon, Nov 2", target: { type: "task", id: "far" } },
        { key: "task-none", title: "Task none", when: null, target: { type: "task", id: "none" } },
      ]);
    });

    it("skips a source that failed", () => {
      // A failed CRM read leaves followUps off the briefing; the rest of the day still lists.
      const data = briefing({ failed: ["crm"], tasks: [task("t1", "2026-10-21T00:00:00.000Z")] });

      expect(data.followUps).toBeUndefined();
      expect(buildAttention(data, NOW).items.map((item) => item.kind)).toEqual(["task"]);
    });

    it("is empty, and does not throw, when every source failed", () => {
      const data = briefing({ failed: ["calendar", "email", "tasks", "holds", "crm"] });

      expect(buildAttention(data, NOW)).toEqual({ items: [], later: [] });
    });

    // A page open across a deploy can be handed a briefing from a newer server, with a list or reason it has never seen.
    // Throwing would take Home down with it.
    it("skips a CRM row from a list it doesn't know, and lists the rest", () => {
      const { items } = buildAttention(
        briefing({
          followUps: [
            dana,
            crm({ id: "new", bucket: "waiting_on_them" as HomeFollowUp["bucket"] }),
            // A name every object has is still not one of the lists.
            crm({ id: "inherited", bucket: "constructor" as HomeFollowUp["bucket"] }),
            marcus,
          ],
        }),
        NOW
      );

      expect(items.map((item) => item.key)).toEqual(["crm-c1", "crm-c2"]);
    });

    it("skips a CRM row with a reason it doesn't know, and lists the rest", () => {
      const { items } = buildAttention(
        briefing({ followUps: [dana, crm({ id: "new", dueReason: "promised" as DueReason }), marcus] }),
        NOW
      );

      expect(items.map((item) => item.key)).toEqual(["crm-c1", "crm-c2"]);
    });

    it("reads a deadline or expiry it cannot understand as none", () => {
      const { items, later } = buildAttention(
        briefing({ tasks: [task("bad", "next week")], holds: [hold("bad", "tbd")] }),
        NOW
      );

      expect(items).toEqual([]);
      expect(later.map(({ key, when }) => [key, when])).toEqual([
        ["hold-bad", null],
        ["task-bad", null],
      ]);
    });

    it("leaves the briefing it was given untouched", () => {
      // Sorting in place would throw on frozen arrays, and the briefing is React state.
      const data = deepFreeze(
        structuredClone(
          briefing({
            followUps: [marcus, dana],
            tasks: [
              task("b", "2026-10-21T00:00:00.000Z"),
              task("a", "2026-10-19T00:00:00.000Z"),
              task("c", "2026-11-09T00:00:00.000Z"),
            ],
            holds: [hold("b", "2026-10-21T22:00:00Z"), hold("a", "2026-10-21T15:00:00Z"), hold("c", "2026-10-29T15:00:00Z")],
          })
        )
      );

      const { items, later } = buildAttention(data, NOW);

      expect(items.map((item) => item.key)).toEqual(["crm-c1", "hold-a", "hold-b", "task-a", "task-b", "crm-c2"]);
      expect(later.map((item) => item.key)).toEqual(["hold-c", "task-c"]);
    });
  });

  describe("names stored as Last, First", () => {
    it("greets by first name and shows names first name first", () => {
      const row = crm({
        id: "c9",
        title: "RE: Customer follow-up",
        people: [{ id: "p9", name: "Ortega, Lena" }, { id: "p10", name: "Park, Daniel" }],
      });
      const [item] = buildAttention(briefing({ followUps: [row] }), NOW).items;
      expect(item.title).toBe("Reply to Lena");
      expect(item.label).toBe("Lena Ortega & Daniel Park · RE: Customer follow-up");
      expect(item.person).toEqual({ id: "p9", name: "Lena Ortega" });
    });

    it("names an organization in full rather than by its first word", () => {
      const row = crm({ id: "c10", people: [{ id: "p11", name: "Valley EDC" }] });
      expect(buildAttention(briefing({ followUps: [row] }), NOW).items[0].title).toBe("Reply to Valley EDC");
    });
  });
});

describe("openTarget", () => {
  const handlers = () => ({ thread: vi.fn(), person: vi.fn(), hold: vi.fn(), task: vi.fn(), crm: vi.fn() });

  it.each<[AttentionTarget, keyof ReturnType<typeof handlers>, string[]]>([
    [{ type: "thread", threadId: "th1" }, "thread", ["th1"]],
    [{ type: "person", id: "p1" }, "person", ["p1"]],
    [{ type: "hold", id: "h1" }, "hold", ["h1"]],
    [{ type: "task", id: "t1" }, "task", ["t1"]],
    [{ type: "crm" }, "crm", []],
  ])("calls the one handler for %o, with what it names", (target, name, args) => {
    const open = handlers();
    openTarget(target, open);
    expect(open[name]).toHaveBeenCalledTimes(1);
    expect(open[name]).toHaveBeenCalledWith(...args);
    for (const [other, handler] of Object.entries(open)) {
      if (other !== name) expect(handler).not.toHaveBeenCalled();
    }
  });

  it("refuses a target it has no handler for, rather than doing nothing", () => {
    const open = handlers();
    expect(() => openTarget({ type: "calendar" } as never, open)).toThrow("No way to open");
    for (const handler of Object.values(open)) expect(handler).not.toHaveBeenCalled();
  });
});
