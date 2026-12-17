import { describe, expect, it, vi } from "vitest";
import type { calendar_v3 } from "googleapis";

// calendar-busy pulls in the calendar client and the settings/db layer at import
// time; the functions under test here are pure.
vi.mock("@/lib/google-calendar", () => ({ listEvents: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn() }));

import {
  findOpenSlots,
  getOpenSlotsForDay,
  isSameZonedDay,
  toBusyIntervals,
  workingWindowInZone,
} from "@/lib/calendar-busy";
import { listEvents } from "@/lib/google-calendar";
import { getSetting } from "@/lib/settings";

const NY = "America/New_York";

describe("workingWindowInZone", () => {
  // Asserting absolute instants rather than formatted strings: this is the test
  // that would have caught the production bug regardless of the host's own zone.
  // The old code used server-local hours, so Vercel interpreted the workday in
  // UTC and silently shifted every Eastern suggestion four hours early.
  it("anchors the 9-to-5 workday in Eastern time, not the server zone", () => {
    const { start, end } = workingWindowInZone(
      new Date("2026-07-24T12:00:00Z"),
      NY
    );

    // EDT is UTC-4, so 9am local is 13:00Z and 5pm local is 21:00Z.
    expect(start.toISOString()).toBe("2026-07-24T13:00:00.000Z");
    expect(end.toISOString()).toBe("2026-07-24T21:00:00.000Z");
  });

  it("shifts correctly in standard time", () => {
    const { start, end } = workingWindowInZone(
      new Date("2026-01-15T12:00:00Z"),
      NY
    );

    // EST is UTC-5, so 9am local is 14:00Z and 5pm local is 22:00Z.
    expect(start.toISOString()).toBe("2026-01-15T14:00:00.000Z");
    expect(end.toISOString()).toBe("2026-01-15T22:00:00.000Z");
  });

  it("honours a non-Eastern zone", () => {
    const { start } = workingWindowInZone(
      new Date("2026-07-24T12:00:00Z"),
      "America/Los_Angeles"
    );

    // PDT is UTC-7, so 9am local is 16:00Z.
    expect(start.toISOString()).toBe("2026-07-24T16:00:00.000Z");
  });
});

describe("isSameZonedDay", () => {
  it("compares by the zone's calendar date, not UTC's", () => {
    // 01:00Z on the 25th is still the evening of the 24th in New York.
    const lateEvening = new Date("2026-07-25T01:00:00Z");
    const middayThe24th = new Date("2026-07-24T16:00:00Z");

    expect(isSameZonedDay(lateEvening, middayThe24th, NY)).toBe(true);
    expect(isSameZonedDay(lateEvening, middayThe24th, "UTC")).toBe(false);
  });
});

function event(
  overrides: Partial<calendar_v3.Schema$Event>
): calendar_v3.Schema$Event {
  return {
    summary: "Meeting",
    start: { dateTime: "2026-07-24T14:00:00Z" },
    end: { dateTime: "2026-07-24T15:00:00Z" },
    ...overrides,
  };
}

describe("toBusyIntervals", () => {
  const window = {
    dayStart: new Date("2026-07-24T12:00:00Z"),
    dayEnd: new Date("2026-07-24T22:00:00Z"),
  };

  it("counts an ordinary timed meeting as busy", () => {
    expect(toBusyIntervals([event({})], window)).toHaveLength(1);
  });

  it("ignores meetings this account declined", () => {
    const declined = event({
      attendees: [{ self: true, responseStatus: "declined" }],
    });

    expect(toBusyIntervals([declined], window)).toHaveLength(0);
  });

  it("ignores events marked free/transparent", () => {
    expect(
      toBusyIntervals([event({ transparency: "transparent" })], window)
    ).toHaveLength(0);
  });

  it("ignores plain all-day events, which are reminders rather than commitments", () => {
    const allDay = event({
      start: { date: "2026-07-24" },
      end: { date: "2026-07-25" },
      summary: "send out newsletter",
    });

    expect(toBusyIntervals([allDay], window)).toHaveLength(0);
  });

  it("blocks the whole window for an all-day out-of-office", () => {
    const ooo = event({
      start: { date: "2026-07-24" },
      end: { date: "2026-07-25" },
      eventType: "outOfOffice",
    });

    const busy = toBusyIntervals([ooo], window);

    expect(busy).toHaveLength(1);
    expect(busy[0].start.toISOString()).toBe(window.dayStart.toISOString());
    expect(busy[0].end.toISOString()).toBe(window.dayEnd.toISOString());
  });

  it("blocks only an out-of-office's own dates when the zone is known", () => {
    // Monday 6:45 PM to Tuesday 12:15 AM: a late dinner's search, with Tuesday off.
    const evening = {
      dayStart: new Date("2026-11-02T23:45:00Z"),
      dayEnd: new Date("2026-11-03T05:15:00Z"),
    };
    const tuesdayOff = event({
      start: { date: "2026-11-03" },
      end: { date: "2026-11-04" },
      eventType: "outOfOffice",
      summary: "Vacation",
    });

    expect(toBusyIntervals([tuesdayOff], { ...evening, timeZone: NY })).toEqual([
      { start: new Date("2026-11-03T05:00:00Z"), end: evening.dayEnd, title: "Vacation" },
    ]);
    expect(
      toBusyIntervals(
        [event({ start: { date: "2026-11-05" }, end: { date: "2026-11-06" }, eventType: "outOfOffice" })],
        { ...evening, timeZone: NY }
      )
    ).toEqual([]);
    // Without a zone, the whole window, as before.
    expect(toBusyIntervals([tuesdayOff], evening)).toEqual([
      { start: evening.dayStart, end: evening.dayEnd, title: "Vacation" },
    ]);
  });

  it("ignores working-location markers", () => {
    expect(
      toBusyIntervals([event({ eventType: "workingLocation" })], window)
    ).toHaveLength(0);
  });

  it("ignores cancelled events", () => {
    expect(
      toBusyIntervals([event({ status: "cancelled" })], window)
    ).toHaveLength(0);
  });
});

describe("findOpenSlots", () => {
  const workStart = new Date("2026-07-24T12:00:00Z"); // 8am EDT
  const workEnd = new Date("2026-07-24T22:00:00Z"); // 6pm EDT

  it("returns the whole window when nothing is booked", () => {
    const slots = findOpenSlots([], workStart, workEnd);

    expect(slots).toHaveLength(1);
    expect(slots[0].durationMinutes).toBe(600);
  });

  it("splits around a meeting and applies the buffer", () => {
    const slots = findOpenSlots(
      [
        {
          start: new Date("2026-07-24T15:00:00Z"),
          end: new Date("2026-07-24T16:00:00Z"),
        },
      ],
      workStart,
      workEnd
    );

    expect(slots).toHaveLength(2);
    // 8:00 up to 15 minutes before the 11am meeting.
    expect(slots[0].end.toISOString()).toBe("2026-07-24T14:45:00.000Z");
    // Resumes 15 minutes after it ends.
    expect(slots[1].start.toISOString()).toBe("2026-07-24T16:15:00.000Z");
  });

  it("does not open a phantom slot inside a longer overlapping meeting", () => {
    // A short break nested inside a long conference. Because events iterate by
    // start time, assigning (rather than max-ing) the cursor would drag it back
    // into the conference and offer time that is already booked.
    const slots = findOpenSlots(
      [
        {
          start: new Date("2026-07-24T14:00:00Z"),
          end: new Date("2026-07-24T17:00:00Z"),
        },
        {
          start: new Date("2026-07-24T16:00:00Z"),
          end: new Date("2026-07-24T16:30:00Z"),
        },
      ],
      workStart,
      workEnd
    );

    for (const slot of slots) {
      const overlapsConference =
        slot.start < new Date("2026-07-24T17:00:00Z") &&
        slot.end > new Date("2026-07-24T14:00:00Z");
      expect(overlapsConference).toBe(false);
    }
  });

  it("never offers time that has already passed today", () => {
    const now = new Date("2026-07-24T18:00:00Z"); // 2pm EDT
    const slots = findOpenSlots([], workStart, workEnd, 15, now);

    expect(slots).toHaveLength(1);
    expect(slots[0].start.toISOString()).toBe(now.toISOString());
  });
});

describe("getOpenSlotsForDay", () => {
  it("reaches past the working day only for times that fall outside it", async () => {
    vi.mocked(getSetting).mockResolvedValue(NY);
    vi.mocked(listEvents).mockReset().mockResolvedValue([]);
    const on = new Date("2099-03-02T17:00:00Z");
    const searched = (call: number) =>
      vi.mocked(listEvents).mock.calls[call].map((date) => (date as Date).toISOString());

    // A 5–8 PM dinner hold: 9 AM through 8:15 PM, the buffer past its end.
    await getOpenSlotsForDay({
      on,
      covering: { start: new Date("2099-03-02T22:00:00Z"), end: new Date("2099-03-03T01:00:00Z") },
    });
    expect(searched(0)).toEqual(["2099-03-02T14:00:00.000Z", "2099-03-03T01:15:00.000Z"]);

    // A 9–10 AM option is inside the day, which stays 9 to 5.
    await getOpenSlotsForDay({
      on,
      covering: { start: new Date("2099-03-02T14:00:00Z"), end: new Date("2099-03-02T15:00:00Z") },
    });
    expect(searched(1)).toEqual(["2099-03-02T14:00:00.000Z", "2099-03-02T22:00:00.000Z"]);

    // An 8 AM breakfast hold, 7–10 AM: from 6:45 AM, and the end stays at 5 PM.
    await getOpenSlotsForDay({
      on,
      covering: { start: new Date("2099-03-02T12:00:00Z"), end: new Date("2099-03-02T15:00:00Z") },
    });
    expect(searched(2)).toEqual(["2099-03-02T11:45:00.000Z", "2099-03-02T22:00:00.000Z"]);
  });
});
