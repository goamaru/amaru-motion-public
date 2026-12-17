import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * KITT's create_calendar_event books the time it is given in Arturo's zone.
 * It used to pass the time through `new Date()`, which reads a time with no
 * zone in the server's own zone, UTC on Vercel: 7:30 AM became 2:30 AM Eastern.
 */

const createEvent = vi.fn();

vi.mock("@/lib/google-calendar", () => ({
  getEvent: vi.fn(),
  listEvents: vi.fn().mockResolvedValue([]),
  createEvent: (...a: unknown[]) => createEvent(...a),
}));
vi.mock("@/lib/db", () => ({ query: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn().mockResolvedValue("America/New_York"),
}));

const { executeTool } = await import("@/lib/ai-tools");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-27T14:00:00Z"));
  createEvent.mockReset().mockResolvedValue({ id: "evt-1", htmlLink: "https://calendar.google.com/event?eid=evt-1" });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("create_calendar_event", () => {
  it("books the wall time in Arturo's zone, lets Google place it, and says what it booked", async () => {
    const result = await executeTool("create_calendar_event", {
      title: "Grupo 21: Bootcamp",
      start_time: "2026-11-04T07:30:00",
      end_time: "2026-11-04T08:30:00",
    });

    expect(result.success).toBe(true);
    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: "Grupo 21: Bootcamp",
        start: { dateTime: "2026-11-04T07:30:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-04T08:30:00", timeZone: "America/New_York" },
      }),
    );
    expect(result.data).toMatchObject({ start: "2026-11-04T07:30:00", end: "2026-11-04T08:30:00", time_zone: "America/New_York" });
  });

  it("keeps the moment a time with its own offset names", async () => {
    await executeTool("create_calendar_event", {
      title: "Call with the West Coast",
      start_time: "2026-11-04T11:00:00-08:00",
      end_time: "2026-11-04T19:30:00Z",
    });

    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        // 11 AM Pacific is 2 PM Eastern; 19:30 UTC is 2:30 PM Eastern.
        start: { dateTime: "2026-11-04T14:00:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-04T14:30:00", timeZone: "America/New_York" },
      }),
    );
  });

  it("asks for the date instead of guessing which Tuesday", async () => {
    const result = await executeTool("create_calendar_event", {
      title: "Lunch",
      start_time: "next Tuesday at 12pm",
      end_time: "next Tuesday at 1pm",
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("is ambiguous");
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("asks for the date when it would book a day already gone", async () => {
    // A month and day with no year is read as this year's.
    vi.setSystemTime(new Date("2026-12-28T15:00:00Z"));
    const result = await executeTool("create_calendar_event", {
      title: "Planning",
      start_time: "Jan 5 at 9am",
      end_time: "Jan 5 at 10am",
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("has already passed");
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("explains a time it can't read instead of making an event", async () => {
    const result = await executeTool("create_calendar_event", {
      title: "Lunch",
      start_time: "sometime soon",
      end_time: "later",
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("start_time could not be parsed");
    expect(createEvent).not.toHaveBeenCalled();
  });
});
