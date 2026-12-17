import { beforeEach, describe, expect, it, vi } from "vitest";

const { listEvents } = vi.hoisted(() => ({ listEvents: vi.fn() }));
vi.mock("@/lib/google-calendar", () => ({ listEvents }));

import {
  nextBusinessDays,
  openWindows,
  suggestCalendarHolds,
} from "@/lib/hold-suggestions";

beforeEach(() => {
  listEvents.mockReset();
  listEvents.mockResolvedValue([]);
});

describe("hold suggestions", () => {
  it("returns the next business days and skips weekends", () => {
    const days = nextBusinessDays(
      new Date("2026-07-17T16:00:00.000Z"),
      3,
      "America/New_York"
    );
    expect(days.map((day) => day.toISOString().slice(0, 10))).toEqual([
      "2026-07-20",
      "2026-07-21",
      "2026-07-22",
    ]);
  });

  it("keeps a 15-minute buffer around meetings and merges overlaps", () => {
    const dayStart = new Date("2026-07-20T08:00:00-04:00");
    const dayEnd = new Date("2026-07-20T18:00:00-04:00");
    const windows = openWindows(
      dayStart,
      dayEnd,
      [
        {
          start: new Date("2026-07-20T10:00:00-04:00").getTime(),
          end: new Date("2026-07-20T11:00:00-04:00").getTime(),
        },
        {
          start: new Date("2026-07-20T10:45:00-04:00").getTime(),
          end: new Date("2026-07-20T12:00:00-04:00").getTime(),
        },
      ],
      30
    );

    expect(windows).toEqual([
      {
        start: "2026-07-20T12:00:00.000Z",
        end: "2026-07-20T13:45:00.000Z",
      },
      {
        start: "2026-07-20T16:15:00.000Z",
        end: "2026-07-20T22:00:00.000Z",
      },
    ]);
  });

  it("does not return gaps shorter than the requested duration", () => {
    const dayStart = new Date("2026-07-20T08:00:00-04:00");
    const dayEnd = new Date("2026-07-20T10:00:00-04:00");
    const windows = openWindows(
      dayStart,
      dayEnd,
      [
        {
          start: new Date("2026-07-20T08:45:00-04:00").getTime(),
          end: new Date("2026-07-20T09:15:00-04:00").getTime(),
        },
      ],
      60
    );
    expect(windows).toEqual([]);
  });

  it("defaults to offering days three through seven business days out", async () => {
    // Anchor is Friday 2026-07-17. Business days: #1=Jul 20, #2=Jul 21,
    // #3=Jul 22 … #7=Jul 28. Prospects need runway to respond, so the
    // default window starts at day 3 and never reaches past day 7.
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-07-17T16:00:00.000Z"),
      count: 5,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
    });

    expect(slots.map((slot) => slot.start.slice(0, 10))).toEqual([
      "2026-07-22",
      "2026-07-23",
      "2026-07-24",
      "2026-07-27",
      "2026-07-28",
    ]);
  });

  // Nov 19 2026: times asked for that week came from a window holding Thanksgiving.
  it("never counts a holiday as a business day", async () => {
    // Anchor is Thursday 2026-11-19. Business days: #1=Nov 20, #2=Nov 23,
    // #3=Nov 24, #4=Nov 25, then Thanksgiving and the Friday after it are
    // skipped: #5=Nov 30, #6=Dec 1, #7=Dec 2.
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-11-19T16:00:00.000Z"),
      count: 5,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
    });

    expect(slots.map((slot) => slot.start.slice(0, 10))).toEqual([
      "2026-11-24",
      "2026-11-25",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
  });

  it("leaves holidays out of a date window", async () => {
    // "The week after Christmas" ends on New Year's Day.
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-11-19T16:00:00.000Z"),
      count: 5,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
      dateFrom: "2026-12-28",
      dateTo: "2027-01-01",
    });

    expect(slots.map((slot) => slot.start.slice(0, 10))).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
    ]);
  });

  it.each([
    ["the Friday after Thanksgiving, asked for alone", { dateFrom: "2026-11-27", dateTo: "2026-11-27" }],
    // "A Thursday or Friday next week", asked the week before Thanksgiving.
    ["Thanksgiving week's Thursday and Friday", { dateFrom: "2026-11-23", dateTo: "2026-11-27", weekdays: [4, 5] }],
    // "Next Monday", asked the week before Martin Luther King Jr. Day.
    ["Martin Luther King Jr. Day", { dateFrom: "2027-01-18", dateTo: "2027-01-18" }],
  ])("never offers a holiday, even when it is all a window holds: %s", async (_, window) => {
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-11-19T16:00:00.000Z"),
      count: 3,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
      ...window,
    });

    expect(slots).toEqual([]);
  });

  it("lets callers shrink the lead for same-week holds", async () => {
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-07-17T16:00:00.000Z"),
      minLeadBusinessDays: 1,
      businessDays: 3,
      count: 3,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
    });

    expect(slots.map((slot) => slot.start.slice(0, 10))).toEqual([
      "2026-07-20",
      "2026-07-21",
      "2026-07-22",
    ]);
  });

  it("offers only 30 minutes while requiring a three-hour in-person window", async () => {
    const slots = await suggestCalendarHolds({
      anchor: new Date(2026, 6, 17, 12),
      businessDays: 3,
      count: 3,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "in_person",
      timeZone: "America/New_York",
    });

    expect(slots).toHaveLength(3);
    for (const slot of slots) {
      expect(Date.parse(slot.end) - Date.parse(slot.start)).toBe(30 * 60 * 1000);
      expect(Date.parse(slot.start) - Date.parse(slot.protectedStart ?? "")).toBe(
        60 * 60 * 1000
      );
      expect(Date.parse(slot.protectedEnd ?? "") - Date.parse(slot.protectedStart ?? "")).toBe(
        3 * 60 * 60 * 1000
      );
    }
  });

  it("anchors working hours in Eastern time when the server runs in UTC", async () => {
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-07-27T17:56:00.000Z"),
      minLeadBusinessDays: 1,
      businessDays: 3,
      count: 3,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
    });

    expect(slots).toEqual([
      {
        start: "2026-07-28T13:00:00.000Z",
        end: "2026-07-28T13:30:00.000Z",
      },
      {
        start: "2026-07-29T13:00:00.000Z",
        end: "2026-07-29T13:30:00.000Z",
      },
      {
        start: "2026-07-30T13:00:00.000Z",
        end: "2026-07-30T13:30:00.000Z",
      },
    ]);
    expect(listEvents.mock.calls[0]?.[0].toISOString()).toBe(
      "2026-07-28T13:00:00.000Z"
    );
    expect(listEvents.mock.calls[0]?.[1].toISOString()).toBe(
      "2026-07-28T21:00:00.000Z"
    );
  });

  it("offers fixed start times in order, skipping one a meeting would crowd", async () => {
    // Jul 22: a call until 11:50 leaves no 15-minute buffer before a Zoom lunch at noon.
    listEvents.mockImplementation(async (from: Date) => from.toISOString().startsWith("2026-07-22")
      ? [{ start: { dateTime: "2026-07-22T11:00:00-04:00" }, end: { dateTime: "2026-07-22T11:50:00-04:00" } }]
      : []);
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-07-17T16:00:00.000Z"),
      count: 3,
      durationMinutes: 60,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
      startTimes: ["12:00", "12:30", "13:00"],
    });

    expect(slots.map((slot) => slot.start)).toEqual([
      "2026-07-22T16:30:00.000Z",
      "2026-07-23T16:00:00.000Z",
      "2026-07-24T16:00:00.000Z",
    ]);
  });

  it("searches the evening for dinner, travel included", async () => {
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-07-17T16:00:00.000Z"),
      count: 1,
      durationMinutes: 60,
      distinctDaysOnly: true,
      meetingMode: "in_person",
      timeZone: "America/New_York",
      startTimes: ["18:30", "19:00", "19:30"],
    });

    expect(slots).toEqual([
      {
        start: "2026-07-22T22:30:00.000Z",
        end: "2026-07-22T23:30:00.000Z",
        protectedStart: "2026-07-22T21:30:00.000Z",
        protectedEnd: "2026-07-23T00:30:00.000Z",
      },
    ]);
    // 5:15 PM to 9:45 PM: the earliest travel to the latest return, plus the buffer.
    expect(listEvents.mock.calls[0]?.[0].toISOString()).toBe("2026-07-22T21:15:00.000Z");
    expect(listEvents.mock.calls[0]?.[1].toISOString()).toBe("2026-07-23T01:45:00.000Z");
  });

  it("keeps lunch at noon on both sides of the clock change", async () => {
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-10-22T16:00:00.000Z"),
      count: 2,
      durationMinutes: 60,
      distinctDaysOnly: true,
      meetingMode: "in_person",
      timeZone: "America/New_York",
      dateFrom: "2026-10-30",
      dateTo: "2026-11-02",
      startTimes: ["12:00", "12:30", "13:00"],
    });

    expect(slots.map((slot) => slot.start)).toEqual([
      "2026-10-30T16:00:00.000Z",
      "2026-11-02T17:00:00.000Z",
    ]);
  });

  it("never offers two overlapping times on one day", async () => {
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-07-17T16:00:00.000Z"),
      businessDays: 1,
      count: 3,
      durationMinutes: 60,
      meetingMode: "zoom",
      timeZone: "America/New_York",
      startTimes: ["12:00", "12:30", "13:00"],
    });

    expect(slots.map((slot) => slot.start)).toEqual([
      "2026-07-22T16:00:00.000Z",
      "2026-07-22T17:00:00.000Z",
    ]);
  });

  it("never offers a fixed time that has already passed today", async () => {
    // 2 PM on Wednesday Jul 22: that day's lunch times are gone.
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-07-22T18:00:00.000Z"),
      count: 3,
      durationMinutes: 60,
      distinctDaysOnly: true,
      meetingMode: "zoom",
      timeZone: "America/New_York",
      dateFrom: "2026-07-22",
      dateTo: "2026-07-24",
      startTimes: ["12:00", "12:30", "13:00"],
    });

    expect(slots.map((slot) => slot.start)).toEqual([
      "2026-07-23T16:00:00.000Z",
      "2026-07-24T16:00:00.000Z",
    ]);
  });

  it("keeps a late dinner on the evening before a day off", async () => {
    listEvents.mockResolvedValue([
      { eventType: "outOfOffice", start: { date: "2026-11-03" }, end: { date: "2026-11-04" } },
    ]);
    const slots = await suggestCalendarHolds({
      anchor: new Date("2026-10-22T16:00:00.000Z"),
      count: 3,
      durationMinutes: 60,
      distinctDaysOnly: true,
      meetingMode: "in_person",
      timeZone: "America/New_York",
      dateFrom: "2026-11-02",
      dateTo: "2026-11-06",
      startTimes: ["20:00", "20:30", "21:00", "21:30", "22:00"],
    });

    // Monday 8 PM stays; Tuesday, the day off, has none.
    expect(slots.map((slot) => slot.start)).toEqual([
      "2026-11-03T01:00:00.000Z",
      "2026-11-05T01:00:00.000Z",
      "2026-11-06T01:00:00.000Z",
    ]);
  });

  it("offers nothing when no start time is allowed", async () => {
    await expect(
      suggestCalendarHolds({ timeZone: "America/New_York", startTimes: [] })
    ).resolves.toEqual([]);
    expect(listEvents).not.toHaveBeenCalled();
  });
});
