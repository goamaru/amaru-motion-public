import { beforeEach, describe, expect, it, vi } from "vitest";
import type { calendar_v3 } from "googleapis";

const listEvents = vi.fn<(...args: unknown[]) => Promise<calendar_v3.Schema$Event[]>>();

vi.mock("@/lib/google-calendar", () => ({
  listEvents: (...args: unknown[]) => listEvents(...args),
}));
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async () => "America/New_York"),
}));

import { getDayAvailability, parseDateKey } from "@/lib/calendar-day";

function timed(
  id: string,
  summary: string,
  start: string,
  end: string,
  extra: Partial<calendar_v3.Schema$Event> = {}
): calendar_v3.Schema$Event {
  return {
    id,
    summary,
    start: { dateTime: start },
    end: { dateTime: end },
    ...extra,
  };
}

beforeEach(() => {
  listEvents.mockReset();
});

describe("parseDateKey", () => {
  it("accepts a real date and rejects malformed or impossible ones", () => {
    expect(parseDateKey("2026-09-07")).toEqual({ year: 2026, month: 9, day: 7 });
    expect(parseDateKey("2026-02-30")).toBeNull();
    expect(parseDateKey("9/7/2026")).toBeNull();
  });
});

describe("getDayAvailability", () => {
  it("lists the day's events and the working-hours gaps around them", async () => {
    // Monday Sept 7 2026, one 10–11 AM EDT meeting (14:00–15:00Z).
    listEvents.mockResolvedValue([
      timed("m1", "NOPI sync", "2026-09-07T14:00:00Z", "2026-09-07T15:00:00Z"),
    ]);

    const day = await getDayAvailability({
      date: "2026-09-07",
      now: new Date("2026-09-01T12:00:00Z"),
    });

    expect(day.dateLabel).toBe("Monday, September 7");
    expect(day.timeZoneAbbr).toBe("EDT");
    expect(day.events.map((event) => event.summary)).toEqual(["NOPI sync"]);

    // 9:00–9:45 (15-minute buffer before the meeting) and 11:15–5:00.
    expect(
      day.openWindows.map((window) => `${window.startLabel}–${window.endLabel}`)
    ).toEqual(["9:00 AM–9:45 AM", "11:15 AM–5:00 PM"]);

    // The lookup covered the whole calendar day, not just working hours.
    const [rangeStart, rangeEnd] = listEvents.mock.calls[0] as [Date, Date];
    expect(rangeStart.toISOString()).toBe("2026-09-07T04:00:00.000Z");
    expect(rangeEnd.toISOString()).toBe("2026-09-08T04:00:00.000Z");
  });

  it("drops cancelled events and respects the minimum window length", async () => {
    listEvents.mockResolvedValue([
      timed("c", "Cancelled", "2026-09-07T13:00:00Z", "2026-09-07T14:00:00Z", {
        status: "cancelled",
      }),
      timed("a", "A", "2026-09-07T13:30:00Z", "2026-09-07T20:15:00Z"),
    ]);

    const day = await getDayAvailability({
      date: "2026-09-07",
      minDurationMinutes: 60,
      now: new Date("2026-09-01T12:00:00Z"),
    });

    expect(day.events.map((event) => event.id)).toEqual(["a"]);
    // 9:00–9:15 (15 min) and 4:30–5:00 (30 min) are both under an hour.
    expect(day.openWindows).toEqual([]);
  });

  it("does not offer windows that have already passed today", async () => {
    listEvents.mockResolvedValue([]);
    // 2:00 PM EDT on the day itself.
    const day = await getDayAvailability({
      date: "2026-09-07",
      now: new Date("2026-09-07T18:00:00Z"),
    });
    expect(day.openWindows.map((window) => window.startLabel)).toEqual(["2:00 PM"]);
  });

  it("rejects a malformed date", async () => {
    await expect(getDayAvailability({ date: "nope" })).rejects.toThrow(/YYYY-MM-DD/);
  });
});
