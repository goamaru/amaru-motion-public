import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the new Home reads off /api/briefing beyond the day's rows: who is in
 * each meeting and whether the user declined it, which sources could not be
 * read, the user's own day, the CRM follow-ups cut down to what Home draws,
 * and every task that is due.
 */

const { listEvents, listInboxMessages, query, getSetting, todayWithCounts } = vi.hoisted(() => ({
  listEvents: vi.fn(),
  listInboxMessages: vi.fn(),
  query: vi.fn(),
  getSetting: vi.fn(),
  todayWithCounts: vi.fn(),
}));

vi.mock("@/lib/acting-user", () => ({ requireActingUserId: vi.fn(async () => "00000000-0000-4000-8000-000000000001") }));
vi.mock("@/lib/crm/store/today", () => ({ todayWithCounts }));
vi.mock("@/lib/google-calendar", () => ({ listEvents }));
vi.mock("@/lib/google-gmail", () => ({ listInboxMessages }));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/settings", () => ({ getSetting }));

// buildBriefingData memoizes into a module-level TTL cache, so each load needs a
// fresh module instance to observe its own fixture rather than the previous one.
async function loadBriefing() {
  vi.resetModules();
  const { buildBriefingData } = await import("@/lib/briefing");
  return buildBriefingData();
}

const COUNTS = { your_move: 0, follow_up: 0, coming_up: 0, not_contacted: 0 };

function meeting(id: string, attendees?: unknown[]) {
  return {
    id,
    summary: "Harbor City check-in",
    status: "confirmed",
    start: { dateTime: "2026-10-22T10:00:00-04:00" },
    end: { dateTime: "2026-10-22T10:30:00-04:00" },
    ...(attendees ? { attendees } : {}),
  };
}

function todayRow(id: string, bucket: string, overrides: Record<string, unknown> = {}) {
  return { id, bucket, title: `Deal ${id}`, reason: "They wrote last", due_on: null, ...overrides };
}

/** A conversation Today has stamped as due: why, and the New York day it came due. */
function dueRow(id: string, bucket: string, dueReason: string, cameDueOn: string, overrides: Record<string, unknown> = {}) {
  return todayRow(id, bucket, { kind: "conversation", due_reason: dueReason, came_due_on: cameDueOn, ...overrides });
}

/** A task as the tasks table returns it. */
function taskRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Task ${id}`,
    priority: 3,
    deadline: null,
    estimated_minutes: null,
    scheduled_start: null,
    status: "pending",
    created_at: "2026-10-01T12:00:00.000Z",
    ...overrides,
  };
}

const serverZone = process.env.TZ;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  // Run as Vercel does, so server-local dates cannot pass by accident.
  process.env.TZ = "UTC";
});

afterAll(() => {
  if (serverZone === undefined) delete process.env.TZ;
  else process.env.TZ = serverZone;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); // 8:00 AM EDT
  listEvents.mockReset().mockResolvedValue([]);
  listInboxMessages.mockReset().mockResolvedValue([]);
  query.mockReset().mockResolvedValue([]);
  getSetting.mockReset().mockResolvedValue("America/New_York");
  todayWithCounts.mockReset().mockResolvedValue({ rows: [], counts: COUNTS });
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
});

describe("briefing attendees", () => {
  it("lists other attendees by name, without me or rooms", async () => {
    listEvents.mockResolvedValue([
      meeting("m1", [
        { email: "arturo@goamaru.com", self: true },
        { email: "kevin.lin@harborcity.org", displayName: "Kevin Lin" },
        { email: "room-4@resource.calendar.google.com", resource: true },
        { email: "sam@harborcity.org" },
      ]),
    ]);

    const [event] = (await loadBriefing()).calendar.events;

    expect(event.attendees).toEqual(["Kevin Lin", "sam"]);
    expect(event.declined).toBe(false);
  });

  it("marks a meeting I declined", async () => {
    listEvents.mockResolvedValue([
      meeting("mine", [
        { email: "arturo@goamaru.com", self: true, responseStatus: "declined" },
        { email: "kevin.lin@harborcity.org" },
      ]),
      meeting("theirs", [
        { email: "arturo@goamaru.com", self: true, responseStatus: "accepted" },
        { email: "kevin.lin@harborcity.org", responseStatus: "declined" },
      ]),
    ]);

    const { events } = (await loadBriefing()).calendar;

    // Only my own answer counts; someone else declining leaves it on my day.
    expect(events.map((event) => [event.id, event.declined])).toEqual([
      ["mine", true],
      ["theirs", false],
    ]);
  });

  it("gives an event with no guest list no attendees and not declined", async () => {
    listEvents.mockResolvedValue([meeting("solo")]);

    const [event] = (await loadBriefing()).calendar.events;

    expect(event.attendees).toEqual([]);
    expect(event.declined).toBe(false);
  });
});

describe("briefing failed sources", () => {
  it("says which sources failed", async () => {
    listEvents.mockRejectedValue(new Error("calendar down"));
    todayWithCounts.mockRejectedValue(new Error("crm down"));

    const briefing = await loadBriefing();

    expect(briefing.failed).toEqual(["calendar", "crm"]);
    expect(briefing.calendar.events).toEqual([]);
    expect(briefing.followUps).toBeUndefined();
  });

  it("names every source that failed, in the order they load", async () => {
    listEvents.mockRejectedValue(new Error("down"));
    listInboxMessages.mockRejectedValue(new Error("down"));
    query.mockRejectedValue(new Error("down")); // tasks and holds both read the database
    todayWithCounts.mockRejectedValue(new Error("down"));

    expect((await loadBriefing()).failed).toEqual(["calendar", "email", "tasks", "holds", "crm"]);
  });

  it("reports nothing failed when every source loads", async () => {
    expect((await loadBriefing()).failed).toEqual([]);
  });

  // The screen only says a source couldn't load; the log is where a source that keeps failing is found.
  it("logs why each source failed", async () => {
    const down = new Error("down");
    listEvents.mockRejectedValue(down);
    listInboxMessages.mockRejectedValue(down);
    query.mockRejectedValue(down);
    todayWithCounts.mockRejectedValue(down);

    await loadBriefing();

    expect(warn.mock.calls.map(([message]: unknown[]) => message)).toEqual([
      "[briefing] Calendar error:", "[briefing] Email error:", "[briefing] Tasks error:", "[briefing] Holds error:", "[briefing] CRM error:",
    ]);
    expect(warn).toHaveBeenCalledWith("[briefing] Holds error:", down);
    expect(warn).toHaveBeenCalledWith("[briefing] CRM error:", down);
  });
});

// A briefing is kept for 15 seconds, so a burst of reads costs the sources one request. These keep one module instance
// and ask it more than once, which loadBriefing's fresh module can't.
describe("briefing cache", () => {
  async function briefingReader() {
    vi.resetModules();
    return (await import("@/lib/briefing")).buildBriefingData;
  }

  it("asks the sources again after one failed, so Try again can get a different answer", async () => {
    const read = await briefingReader();
    listEvents.mockRejectedValueOnce(new Error("calendar down"));

    expect((await read()).failed).toEqual(["calendar"]);
    // Home's Try again, a moment later: not the same failure back.
    expect((await read()).failed).toEqual([]);
    expect(listEvents).toHaveBeenCalledTimes(2);
  });

  it("keeps a briefing whose sources all loaded for 15 seconds", async () => {
    const read = await briefingReader();

    const first = await read();
    expect(await read()).toBe(first);
    vi.advanceTimersByTime(14_999);
    expect(await read()).toBe(first);
    expect(listEvents).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2);
    expect(await read()).not.toBe(first);
    expect(listEvents).toHaveBeenCalledTimes(2);
  });

  it("still shares one load between reads that arrive together, failed or not", async () => {
    const read = await briefingReader();
    listEvents.mockRejectedValue(new Error("calendar down"));

    const [a, b] = await Promise.all([read(), read()]);

    expect(a).toBe(b);
    expect(a.failed).toEqual(["calendar"]);
    expect(listEvents).toHaveBeenCalledTimes(1);
  });

  // Home asks for a fresh briefing right after it changes something, when the copy may still show the old state.
  it("a fresh briefing doesn't reuse the copy", async () => {
    const read = await briefingReader();

    const first = await read();
    expect(await read()).toBe(first);
    expect(listEvents).toHaveBeenCalledTimes(1);

    listEvents.mockResolvedValueOnce([meeting("after-the-change")]);
    const fresh = await read({ fresh: true });

    expect(listEvents).toHaveBeenCalledTimes(2);
    expect(fresh).not.toBe(first);
    expect(fresh.calendar.events.map((event) => event.id)).toEqual(["after-the-change"]);
    // It becomes the copy, so the next plain read is as new as it is.
    expect(await read()).toBe(fresh);
    expect(listEvents).toHaveBeenCalledTimes(2);
  });

  it("lets a load that was running when a fresh one began finish without replacing it", async () => {
    const read = await briefingReader();
    let finishOlder!: (events: unknown[]) => void;
    listEvents.mockImplementationOnce(() => new Promise((resolve) => { finishOlder = resolve; }));
    const older = read();
    // Its read of the calendar is under way, on the entry the fresh one is about to replace.
    await vi.waitFor(() => expect(listEvents).toHaveBeenCalledTimes(1));

    listEvents.mockResolvedValueOnce([meeting("after-the-change")]);
    const fresh = await read({ fresh: true });
    finishOlder([meeting("before-the-change")]);
    await older;

    // The older load's answer went to the entry it started on, not to the copy everyone reads now.
    expect(await read()).toBe(fresh);
    expect((await read()).calendar.events.map((event) => event.id)).toEqual(["after-the-change"]);
    expect(listEvents).toHaveBeenCalledTimes(2);
  });

  // The copies are kept per person, up to 100 of them. These read one after another as different people.
  async function readersAs() {
    vi.resetModules();
    const { requireActingUserId } = await import("@/lib/acting-user");
    const { buildBriefingData } = await import("@/lib/briefing");
    return (userId: string, options?: { fresh?: boolean }) => {
      vi.mocked(requireActingUserId).mockResolvedValue(userId);
      return buildBriefingData(options);
    };
  }

  it("gives each person a copy of their own, and a fresh read replaces only the reader's", async () => {
    const readAs = await readersAs();
    const a = await readAs("user-a");
    const b = await readAs("user-b");
    expect(b).not.toBe(a);

    const freshA = await readAs("user-a", { fresh: true });
    expect(freshA).not.toBe(a);
    expect(await readAs("user-a")).toBe(freshA);
    expect(await readAs("user-b")).toBe(b);
  });

  it("holds 100 people's copies; a new person pushes the oldest out, a fresh read from someone already held doesn't", async () => {
    const readAs = await readersAs();
    const oldest = await readAs("user-0");
    for (let n = 1; n < 100; n++) await readAs(`user-${n}`);

    await readAs("user-99", { fresh: true });
    expect(await readAs("user-0")).toBe(oldest);

    await readAs("user-100");
    expect(await readAs("user-0")).not.toBe(oldest);
  });
});

describe("briefing day", () => {
  it("gives the user's timezone and today's date key", async () => {
    getSetting.mockResolvedValue("America/Los_Angeles");
    vi.setSystemTime(new Date("2026-10-22T05:30:00Z")); // 10:30 PM PDT on Oct 21; UTC is already Oct 22

    const briefing = await loadBriefing();

    expect(briefing.timeZone).toBe("America/Los_Angeles");
    expect(briefing.todayKey).toBe("2026-10-21");
  });
});

describe("briefing follow-ups", () => {
  it("maps follow-ups to what Home needs", async () => {
    const row = {
      id: "c1",
      kind: "conversation",
      bucket: "your_move",
      channel: "email",
      external_id: "t1",
      title: "Spring pilot",
      reason: "They wrote last",
      due_on: "2026-10-20",
      due_reason: "request",
      came_due_on: "2026-10-19",
      last_inbound_at: "2026-10-19T18:02:00Z",
      people: [{ id: "p1", name: "Dana Whitfield" }],
      context: { summary: "Dana needs pricing for 40 students" },
    };
    todayWithCounts.mockResolvedValue({ rows: [row], counts: COUNTS });

    const email = await loadBriefing();

    expect(email.followUps?.items).toEqual([
      {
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
        lastMessageAt: null,
        repliedAt: null,
        people: [{ id: "p1", name: "Dana Whitfield" }],
        channel: "email",
        notSorted: false,
        dealId: null,
        reminderIfReplied: null,
      },
    ]);

    // Only a Gmail thread can be opened in Email; a LinkedIn conversation has none to open.
    todayWithCounts.mockResolvedValue({ rows: [{ ...row, channel: "linkedin" }], counts: COUNTS });

    const linkedin = await loadBriefing();

    expect(linkedin.followUps?.items[0].threadId).toBeNull();
  });

  it("keeps only the fields Home draws, and only the id and name of each person", async () => {
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("c2", "follow_up", "nudge", "2026-10-16", {
          due_on: "2026-10-16",
          state: "gone_quiet",
          nudge_number: 1,
          channel: "email",
          external_id: "t2",
          last_message_at: "2026-10-12T15:00:00Z",
          replied_at: "2026-10-12T15:00:00.000Z",
          not_sorted: false,
          draft_ids: ["d1"],
          deal_id: "deal-1",
          people: [{ id: "p2", name: "Sam Ortiz", emails: ["sam@harborcity.org"] }],
          context: { elapsed: "10 days", summary: null, why: "No reply since the intro" },
        }),
      ],
      counts: COUNTS,
    });

    const { followUps } = await loadBriefing();

    expect(followUps?.items).toEqual([
      {
        id: "c2",
        title: "Deal c2",
        reason: "They wrote last",
        due_on: "2026-10-16",
        bucket: "follow_up",
        kind: "conversation",
        dueReason: "nudge",
        cameDueOn: "2026-10-16",
        wroteOn: null,
        youWroteOn: "2026-10-12",
        summary: null,
        threadId: "t2",
        // What a reply written on Home reads the conversation by, as Today's does.
        lastMessageAt: "2026-10-12T15:00:00.000Z",
        repliedAt: "2026-10-12T15:00:00.000Z",
        people: [{ id: "p2", name: "Sam Ortiz" }],
        // What the card's buttons read (D37).
        channel: "email",
        notSorted: false,
        dealId: "deal-1",
        reminderIfReplied: null,
      },
    ]);
  });

  it("says what a card's buttons read: the channel, whether it is sorted, its deal and the reminder a reply would get", async () => {
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("c3", "your_move", "request", "2026-10-19", {
          channel: "email",
          external_id: "t3",
          last_inbound_at: "2026-10-19T18:02:00Z",
          not_sorted: true,
          deal_id: "deal-9",
          reminder_if_replied: "2026-10-27",
        }),
        dueRow("c4", "follow_up", "nudge", "2026-10-18", { channel: "linkedin", due_on: "2026-10-18" }),
      ],
      counts: COUNTS,
    });

    const { followUps } = await loadBriefing();

    expect(followUps?.items.map(({ id, channel, notSorted, dealId, reminderIfReplied }) => ({ id, channel, notSorted, dealId, reminderIfReplied }))).toEqual([
      { id: "c3", channel: "email", notSorted: true, dealId: "deal-9", reminderIfReplied: "2026-10-27" },
      { id: "c4", channel: "linkedin", notSorted: false, dealId: null, reminderIfReplied: null },
    ]);
  });

  it("carries a meeting recap you moved as a reminder, with no thread or messages to date", async () => {
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("m1", "follow_up", "reminder", "2026-10-21", {
          kind: "meeting",
          due_on: "2026-10-21",
          reason: "Suggested meeting recap",
          people: [{ id: "p3", name: "Kevin Lin" }],
          meeting: { starts_at: "2026-10-14T14:00:00.000Z", ends_at: "2026-10-14T14:30:00.000Z" },
        }),
      ],
      counts: COUNTS,
    });

    const { followUps } = await loadBriefing();

    expect(followUps?.items).toEqual([
      {
        id: "m1",
        title: "Deal m1",
        reason: "Suggested meeting recap",
        due_on: "2026-10-21",
        bucket: "follow_up",
        kind: "meeting",
        dueReason: "reminder",
        cameDueOn: "2026-10-21",
        wroteOn: null,
        youWroteOn: null,
        summary: null,
        threadId: null,
        lastMessageAt: null,
        repliedAt: null,
        people: [{ id: "p3", name: "Kevin Lin" }],
        channel: null,
        notSorted: false,
        dealId: null,
        reminderIfReplied: null,
      },
    ]);
  });

  it("dates what each side wrote by its New York day", async () => {
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("c3", "follow_up", "nudge", "2026-10-21", {
          // Postgres hands a timestamp over as a Date, and both of these are already the next day in UTC.
          last_inbound_at: new Date("2026-10-20T02:30:00Z"), // 10:30 PM on Oct 19 in New York
          replied_at: "2026-10-21T03:15:00.000Z", // 11:15 PM on Oct 20
        }),
      ],
      counts: COUNTS,
    });

    const { followUps } = await loadBriefing();

    expect(followUps?.items[0]).toMatchObject({ wroteOn: "2026-10-19", youWroteOn: "2026-10-20" });
  });

  // A reply on Home reads the conversation as Today's does: by its newest message, and drops a kept reply once you have
  // replied since. So both are moments, written as Today's answer writes them, never cut to a day.
  it("carries the newest message and your latest reply as moments", async () => {
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("c4", "your_move", "request", "2026-10-21", {
          channel: "email",
          external_id: "t4",
          // Postgres hands a timestamp over as a Date; Today's answer writes it out in full.
          last_message_at: new Date("2026-10-21T03:15:00Z"),
          replied_at: "2026-10-20T14:00:00.000Z",
        }),
        // One bad value can't take Home's follow-ups down: it reads as none.
        dueRow("c5", "your_move", "request", "2026-10-21", { last_message_at: "not a date", replied_at: null }),
      ],
      counts: COUNTS,
    });

    const { followUps } = await loadBriefing();

    expect(followUps?.items.map(({ id, lastMessageAt, repliedAt }) => [id, lastMessageAt, repliedAt])).toEqual([
      ["c4", "2026-10-21T03:15:00.000Z", "2026-10-20T14:00:00.000Z"],
      ["c5", null, null],
    ]);
  });

  it("keeps every current row in Home's order, and leaves out what isn't due, with the counts as given", async () => {
    const counts = { your_move: 3, follow_up: 4, coming_up: 1, needs_review: 2, not_contacted: 1 };
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("nudge-new", "follow_up", "nudge", "2026-10-12"),
        todayRow("later", "coming_up", { kind: "conversation", due_on: "2026-10-30" }),
        dueRow("wrote-new", "your_move", "request", "2026-10-20"),
        dueRow("planned", "follow_up", "planned", "2026-10-18"),
        todayRow("you-wrote-last", "needs_review", { kind: "conversation" }),
        dueRow("wrote-old", "your_move", "request", "2026-10-09"),
        dueRow("reminder", "follow_up", "reminder", "2026-10-22"),
        { id: "cold", kind: "person", bucket: null, title: "Riley Park", reason: "Not contacted yet", due_on: null },
        dueRow("nudge-old", "follow_up", "nudge", "2026-10-10"),
        dueRow("unsorted", "needs_review", "unsorted", "2026-10-21"),
        dueRow("wrote-mid", "your_move", "request", "2026-10-15"),
      ],
      counts,
    });

    const { followUps } = await loadBriefing();

    // Eight, not five: the order is the replies longest waiting first, then unsorted mail, reminders, planned dates and follow-ups.
    expect(followUps?.items.map((item) => [item.id, item.dueReason])).toEqual([
      ["wrote-old", "request"],
      ["wrote-mid", "request"],
      ["wrote-new", "request"],
      ["unsorted", "unsorted"],
      ["reminder", "reminder"],
      ["planned", "planned"],
      ["nudge-old", "nudge"],
      ["nudge-new", "nudge"],
    ]);
    expect(followUps?.items[3].bucket).toBe("needs_review");
    expect(followUps?.older).toBe(0);
    expect(followUps?.counts).toEqual(counts);
  });

  it("picks Home's follow-ups from every row, not page one", async () => {
    // Today lists the longest-waiting first, so 60 stale replies fill page one and the current one comes after.
    const stale = Array.from({ length: 60 }, (_, n) => dueRow(`stale-${n}`, "your_move", "request", "2026-02-10"));
    todayWithCounts.mockResolvedValue({
      rows: [...stale, dueRow("current", "your_move", "request", "2026-10-20")],
      counts: COUNTS,
    });

    const { followUps } = await loadBriefing();

    expect(followUps?.items.map((item) => item.id)).toEqual(["current"]);
    expect(followUps?.older).toBe(60);
  });

  it("judges what is current by the New York day, not the server's", async () => {
    vi.setSystemTime(new Date("2026-10-23T02:00:00Z")); // 10:00 PM on Oct 22 in New York; UTC is already Oct 23
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("edge", "your_move", "request", "2026-10-08"),
        dueRow("past", "your_move", "request", "2026-10-07"),
      ],
      counts: COUNTS,
    });

    const { followUps } = await loadBriefing();

    // Two weeks back from Oct 22 reaches Oct 8. From UTC's Oct 23 it would stop at Oct 9.
    expect(followUps?.items.map((item) => item.id)).toEqual(["edge"]);
    expect(followUps?.older).toBe(1);
  });

  // Today stamps New York days, so Home picks and dates by them too, whatever day the scheduling zone is on.
  it("picks and dates by the New York day when the scheduling zone is a day behind", async () => {
    getSetting.mockResolvedValue("America/Los_Angeles");
    vi.setSystemTime(new Date("2026-10-23T05:00:00Z")); // 1:00 AM on Oct 23 in New York; 10:00 PM on Oct 22 in Los Angeles
    todayWithCounts.mockResolvedValue({
      rows: [
        dueRow("edge", "your_move", "request", "2026-10-08"),
        dueRow("fresh", "your_move", "request", "2026-10-22", {
          last_inbound_at: "2026-10-22T05:30:00Z", // 1:30 AM on Oct 22 in New York; 10:30 PM on Oct 21 in Los Angeles
        }),
      ],
      counts: COUNTS,
    });

    const briefing = await loadBriefing();

    expect(briefing.todayKey).toBe("2026-10-22");
    // Two weeks back from New York's Oct 23 stops at Oct 9. From Los Angeles's Oct 22 it would reach Oct 8.
    expect(briefing.followUps?.items.map((item) => item.id)).toEqual(["fresh"]);
    expect(briefing.followUps?.older).toBe(1);
    expect(briefing.followUps?.items[0].wroteOn).toBe("2026-10-22");
  });

  it("reads the CRM once, as of the briefing's own moment", async () => {
    await loadBriefing();

    expect(todayWithCounts).toHaveBeenCalledTimes(1);
    expect(todayWithCounts).toHaveBeenCalledWith(new Date("2026-10-22T12:00:00Z"));
  });
});

describe("briefing tasks", () => {
  // Answers each task read by its SQL: the due read is the one asking by deadline.
  function stubTasks({ pressing, due }: { pressing: unknown[]; due: unknown[] }) {
    query.mockImplementation(async (sql: string) => {
      if (!sql.includes("FROM tasks")) return [];
      return sql.includes("deadline <") ? due : pressing;
    });
  }

  it("keeps every due task, however many tasks are open", async () => {
    // The 40 most pressing are read by priority, so a low-priority task due today can fall outside them.
    const pressing = Array.from({ length: 40 }, (_, n) => taskRow(`open-${n}`, { priority: 1 }));
    const due = Array.from({ length: 45 }, (_, n) =>
      taskRow(`due-${n}`, { priority: 4, deadline: "2026-10-22T00:00:00.000Z" })
    );
    stubTasks({ pressing, due });

    const { tasks } = await loadBriefing();

    expect(tasks.items.map((task) => task.id)).toEqual(expect.arrayContaining(due.map((task) => task.id)));
    expect(tasks.items).toHaveLength(85);
    expect(tasks.total).toBe(85);
  });

  it("lists a task once when both reads find it", async () => {
    const today = { deadline: "2026-10-22T00:00:00.000Z" };
    stubTasks({
      pressing: [taskRow("a"), taskRow("b", today)],
      due: [taskRow("b", today), taskRow("c", { deadline: "2026-10-21T00:00:00.000Z" })],
    });

    const { tasks } = await loadBriefing();

    expect(tasks.items.map((task) => task.id).sort()).toEqual(["a", "b", "c"]);
    expect(tasks.total).toBe(3);
    expect(tasks.unscheduledCount).toBe(3);
  });

  it("puts the merged tasks in order of urgency, so one only the due read found can come first", async () => {
    stubTasks({
      pressing: [taskRow("calm", { priority: 3 })],
      due: [taskRow("late", { priority: 4, deadline: "2026-10-20T00:00:00.000Z" })],
    });

    const { tasks } = await loadBriefing();

    // Overdue lifts a Low task to Urgent.
    expect(tasks.items.map((task) => [task.id, task.priority])).toEqual([
      ["late", 1],
      ["calm", 3],
    ]);
  });

  it("gives each task its status", async () => {
    stubTasks({
      pressing: [
        taskRow("a", { status: "scheduled", scheduled_start: "2026-10-22T14:00:00.000Z" }),
        taskRow("b", { status: "waiting" }),
      ],
      due: [],
    });

    const { tasks } = await loadBriefing();

    expect(Object.fromEntries(tasks.items.map((task) => [task.id, task.status]))).toEqual({
      a: "scheduled",
      b: "waiting",
    });
  });

  // The mock can't run SQL, so the text is what says a due task isn't cut.
  it("reads the due tasks without a limit, from the same open tasks", async () => {
    await loadBriefing();

    const reads: string[] = query.mock.calls
      .map(([sql]: unknown[]) => String(sql).replace(/\s+/g, " "))
      .filter((sql: string) => sql.includes("FROM tasks"));
    const open =
      "SELECT id, title, priority, deadline, estimated_minutes, scheduled_start, status, created_at FROM tasks WHERE status IN ('pending', 'scheduled', 'in_progress', 'waiting')";
    const due = reads.find((sql) => sql.includes("deadline <"));

    expect(reads).toHaveLength(2);
    for (const sql of reads) expect(sql).toContain(open);
    expect(due).toContain("AND deadline IS NOT NULL AND deadline < now() + interval '2 days'");
    expect(due).not.toContain("LIMIT");
    expect(reads.filter((sql) => sql.includes("LIMIT 40"))).toHaveLength(1);
  });

  it("says tasks failed when the due read does, rather than list tasks that may be missing one", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("deadline <")) throw new Error("down");
      return sql.includes("FROM tasks") ? [taskRow("a")] : [];
    });

    const briefing = await loadBriefing();

    expect(briefing.failed).toEqual(["tasks"]);
    expect(briefing.tasks.items).toEqual([]);
  });
});
