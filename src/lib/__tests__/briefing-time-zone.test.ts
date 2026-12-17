import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The briefing is built on the server, which on Vercel runs in UTC. Formatting
 * there without a zone listed every Eastern meeting 4 hours late, and a
 * "today" built from the server's midnight ran 8pm to 8pm Eastern — pulling in
 * yesterday's all-day "Home" marker as a duplicate row.
 */

const { listEvents, listInboxMessages, query, getSetting } = vi.hoisted(() => ({
  listEvents: vi.fn(),
  listInboxMessages: vi.fn(),
  query: vi.fn(),
  getSetting: vi.fn(),
}));

vi.mock("@/lib/acting-user",()=>({requireActingUserId:vi.fn(async()=>"00000000-0000-4000-8000-000000000001")}));
vi.mock("@/lib/crm/store/today",()=>({todayWithCounts:vi.fn(async()=>({rows:[],counts:{your_move:0,follow_up:0,coming_up:0,not_contacted:0}}))}));
vi.mock("@/lib/google-calendar", () => ({ listEvents }));
vi.mock("@/lib/google-gmail", () => ({ listInboxMessages }));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/settings", () => ({ getSetting }));

async function loadBriefing() {
  vi.resetModules();
  const { buildBriefingData } = await import("@/lib/briefing");
  return buildBriefingData();
}

function timed(id: string, summary: string, start: string, end: string) {
  return { id, summary, status: "confirmed", start: { dateTime: start }, end: { dateTime: end } };
}

function allDay(id: string, summary: string, start: string, end: string) {
  return {
    id,
    summary,
    status: "confirmed",
    eventType: "workingLocation",
    start: { date: start },
    end: { date: end },
  };
}

// Wednesday, October 7 2026, as Google returns it for an Eastern calendar.
const WEDNESDAY = [
  allDay("home-tue", "Home", "2026-10-06", "2026-10-07"),
  allDay("home-wed", "Home", "2026-10-07", "2026-10-08"),
  timed("block", "Marketing block", "2026-10-07T08:30:00-04:00", "2026-10-07T09:30:00-04:00"),
  timed("call", "Client call", "2026-10-07T10:00:00-04:00", "2026-10-07T10:30:00-04:00"),
  timed("coaching", "Coaching session", "2026-10-07T15:50:00-04:00", "2026-10-07T16:50:00-04:00"),
];

const serverZone = process.env.TZ;

beforeAll(() => {
  // Run as Vercel does, so server-local formatting cannot pass by accident.
  process.env.TZ = "UTC";
});

afterAll(() => {
  if (serverZone === undefined) delete process.env.TZ;
  else process.env.TZ = serverZone;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  listEvents.mockReset().mockResolvedValue(WEDNESDAY);
  listInboxMessages.mockReset().mockResolvedValue([]);
  query.mockReset().mockResolvedValue([]);
  getSetting.mockReset().mockResolvedValue("America/New_York");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("briefing time zone", () => {
  it("lists the user's day at the user's wall-clock times", async () => {
    vi.setSystemTime(new Date("2026-10-07T12:20:00Z")); // 8:20 AM EDT

    const briefing = await loadBriefing();

    expect(briefing.calendar.events.map((event) => [event.time, event.title])).toEqual([
      ["All day", "Home"],
      ["8:30 AM", "Marketing block"],
      ["10:00 AM", "Client call"],
      ["3:50 PM", "Coaching session"],
    ]);
    expect(briefing.calendar.total).toBe(4);
    expect(briefing.date).toBe("Wednesday, October 7");
    expect(briefing.greeting).toBe("Good morning");

    // Eastern midnight to Eastern midnight.
    const [timeMin, timeMax] = listEvents.mock.calls[0];
    expect((timeMin as Date).toISOString()).toBe("2026-10-07T04:00:00.000Z");
    expect((timeMax as Date).toISOString()).toBe("2026-10-08T04:00:00.000Z");
  });

  it("is still the same day in the evening, after UTC has rolled over", async () => {
    vi.setSystemTime(new Date("2026-10-08T01:30:00Z")); // 9:30 PM EDT, Oct 7

    const briefing = await loadBriefing();

    expect(briefing.date).toBe("Wednesday, October 7");
    expect(briefing.greeting).toBe("Good evening");
    const [timeMin, timeMax] = listEvents.mock.calls[0];
    expect((timeMin as Date).toISOString()).toBe("2026-10-07T04:00:00.000Z");
    expect((timeMax as Date).toISOString()).toBe("2026-10-08T04:00:00.000Z");
  });

  it("follows the scheduling time zone setting", async () => {
    vi.setSystemTime(new Date("2026-10-07T15:00:00Z")); // 8:00 AM PDT
    getSetting.mockResolvedValue("America/Los_Angeles");
    listEvents.mockResolvedValue([WEDNESDAY[2]]);

    const briefing = await loadBriefing();

    expect(briefing.calendar.events[0].time).toBe("5:30 AM");
    const [timeMin] = listEvents.mock.calls[0];
    expect((timeMin as Date).toISOString()).toBe("2026-10-07T07:00:00.000Z");
  });

  it("keeps the raw instants for client-side timing", async () => {
    vi.setSystemTime(new Date("2026-10-07T12:20:00Z"));

    const briefing = await loadBriefing();
    const [home, block] = briefing.calendar.events;

    expect(home.startIso).toBeNull();
    expect(block.startIso).toBe("2026-10-07T08:30:00-04:00");
    expect(block.endIso).toBe("2026-10-07T09:30:00-04:00");
  });
});
