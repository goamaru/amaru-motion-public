import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDaySchedule } from "@/lib/home/day-schedule";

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

function calendarEvent(id: string, summary: string) {
  return {
    id,
    summary,
    start: { dateTime: "2026-07-21T15:00:00.000Z" },
    end: { dateTime: "2026-07-21T15:30:00.000Z" },
    status: "confirmed",
  };
}

beforeEach(() => {
  listEvents.mockReset();
  listInboxMessages.mockReset();
  query.mockReset();
  listInboxMessages.mockResolvedValue([]);
  query.mockResolvedValue([]);
});

describe("briefing holds", () => {
  it("flags a title as a hold only when it has the word hold in it", async () => {
    listEvents.mockResolvedValue([
      calendarEvent("a", "Stakeholder sync"),
      calendarEvent("b", "⏳ HOLD: Morgan Chen"),
      calendarEvent("c", "Coffee with Holden"),
      calendarEvent("d", "Hold - Eastgate"),
    ]);

    const briefing = await loadBriefing();

    expect(briefing.calendar.events.map((event) => [event.title, event.isHold])).toEqual([
      ["Stakeholder sync", false],
      ["⏳ HOLD: Morgan Chen", true],
      ["Coffee with Holden", false],
      ["Hold - Eastgate", true],
    ]);
  });

  it("keeps a meeting whose title merely contains hold on the schedule", async () => {
    listEvents.mockResolvedValue([calendarEvent("a", "Stakeholder sync")]);

    const briefing = await loadBriefing();
    const schedule = buildDaySchedule(briefing, new Date("2026-07-21T14:00:00.000Z"));

    // This day's only meeting used to read as a free day.
    expect(schedule).toMatchObject({ state: "next", focus: { title: "Stakeholder sync" } });
  });
});
