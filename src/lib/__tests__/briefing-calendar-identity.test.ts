import { beforeEach, describe, expect, it, vi } from "vitest";

const { listEvents, listInboxMessages, query } = vi.hoisted(() => ({
  listEvents: vi.fn(),
  listInboxMessages: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/acting-user",()=>({requireActingUserId:vi.fn(async()=>"00000000-0000-4000-8000-000000000001")}));
vi.mock("@/lib/crm/store/today",()=>({todayWithCounts:vi.fn(async()=>({rows:[],counts:{your_move:0,follow_up:0,coming_up:0,not_contacted:0}}))}));
vi.mock("@/lib/google-calendar", () => ({ listEvents }));
vi.mock("@/lib/google-gmail", () => ({ listInboxMessages }));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn(async () => "America/New_York") }));

// buildBriefingData memoizes into a module-level TTL cache, so each test needs a
// fresh module instance to observe its own fixture rather than the previous one.
async function loadBriefing() {
  vi.resetModules();
  const { buildBriefingData } = await import("@/lib/briefing");
  return buildBriefingData();
}

function calendarEvent(overrides: Record<string, unknown>) {
  return {
    id: "event-a",
    summary: "Standup",
    start: { dateTime: "2026-07-21T15:00:00.000Z" },
    status: "confirmed",
    ...overrides,
  };
}

beforeEach(() => {
  listEvents.mockReset();
  listInboxMessages.mockReset();
  query.mockReset();
  listInboxMessages.mockResolvedValue([]);
  query.mockResolvedValue([]);
});

describe("briefing calendar identity", () => {
  it("gives double-booked events with identical time and title distinct ids", async () => {
    listEvents.mockResolvedValue([
      calendarEvent({ id: "event-a" }),
      calendarEvent({ id: "event-b" }),
      calendarEvent({ id: "event-c" }),
    ]);

    const briefing = await loadBriefing();
    const ids = briefing.calendar.events.map((event) => event.id);

    // Every row shares time and title — only the Google id separates them.
    const derivedKeys = briefing.calendar.events.map(
      (event) => `cal-${event.time}-${event.title}`
    );
    expect(new Set(derivedKeys).size).toBe(1);

    expect(ids).toEqual(["event-a", "event-b", "event-c"]);
    expect(new Set(ids).size).toBe(3);
  });

  it("keeps ids unique when Google returns the same id twice", async () => {
    listEvents.mockResolvedValue([
      calendarEvent({ id: "dupe" }),
      calendarEvent({ id: "dupe" }),
    ]);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const briefing = await loadBriefing();
    const ids = briefing.calendar.events.map((event) => event.id);

    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    // Silent disambiguation would hide a real upstream problem.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Duplicate calendar event id "dupe"'));
    warn.mockRestore();
  });

  it("keeps ids unique when events arrive with no id at all", async () => {
    listEvents.mockResolvedValue([
      calendarEvent({ id: undefined }),
      calendarEvent({ id: null }),
      calendarEvent({ id: "event-a" }),
    ]);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const briefing = await loadBriefing();
    const ids = briefing.calendar.events.map((event) => event.id);

    expect(ids).toHaveLength(3);
    expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(3);
    // A missing id is an upstream anomaly, not something to paper over.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("has no id"));
    warn.mockRestore();
  });

  it("drops cancelled events without consuming an id slot", async () => {
    listEvents.mockResolvedValue([
      calendarEvent({ id: "event-a" }),
      calendarEvent({ id: "event-b", status: "cancelled" }),
      calendarEvent({ id: "event-c" }),
    ]);

    const briefing = await loadBriefing();

    expect(briefing.calendar.events.map((event) => event.id)).toEqual([
      "event-a",
      "event-c",
    ]);
    expect(briefing.calendar.total).toBe(2);
  });
});
