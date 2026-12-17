import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplyReading } from "@/lib/draft-writer/read-pass";
import { defaultMeetingTypeProfiles, type MeetingTypeProfile } from "@/lib/meeting-types";

const mocks = vi.hoisted(() => ({ suggest: vi.fn(), check: vi.fn() }));
vi.mock("@/lib/hold-suggestions", async () => ({
  ...(await vi.importActual<typeof import("@/lib/hold-suggestions")>("@/lib/hold-suggestions")),
  suggestCalendarHolds: mocks.suggest,
}));
vi.mock("@/lib/draft-writer/their-times", () => ({ checkTheirTimes: mocks.check }));

import { formatSlotLabel, planTimes } from "@/lib/draft-writer/find-times";

const TZ = "America/New_York";
// Wednesday 2026-12-09, 10:00 AM EST
const NOW = new Date("2026-12-09T15:00:00.000Z");
const LINK = "https://cal.example.com/default";

const slot = (day: number, hour = 15) => ({
  start: new Date(Date.UTC(2026, 11, day, hour)).toISOString(),
  end: new Date(Date.UTC(2026, 11, day, hour, 30)).toISOString(),
});

function reading(overrides: Partial<ReplyReading> = {}): ReplyReading {
  return {
    needs: "offer_times", notesRuleOutMeeting: false, meetingTypeId: null, proposed: [],
    window: { from: null, to: null, timeFrom: null, timeTo: null, weekdays: [] },
    meal: null, inPerson: false, meetingWith: null, ...overrides,
  };
}

function plan(r: ReplyReading, extra: Partial<Parameters<typeof planTimes>[0]> = {}) {
  return planTimes({
    reading: r, profiles: defaultMeetingTypeProfiles(LINK), defaultBookingLink: LINK,
    conversationText: "", timeZone: TZ, now: NOW, heldForThem: [], ...extra,
  });
}

beforeEach(() => {
  mocks.suggest.mockReset();
  mocks.check.mockReset();
  mocks.check.mockResolvedValue([]);
});

describe("planTimes", () => {
  it("offers 3 times on different days, 3 to 7 business days out", async () => {
    mocks.suggest.mockResolvedValue([slot(16), slot(15), slot(17)]);
    const result = await plan(reading());
    expect(mocks.suggest).toHaveBeenCalledWith(expect.objectContaining({
      minLeadBusinessDays: 3, businessDays: 5, count: 3, distinctDaysOnly: true, durationMinutes: 30, meetingMode: "zoom",
    }));
    expect(result.options.map((o) => o.ref)).toEqual(["T1", "T2", "T3"]);
    expect(result.options[0].start < result.options[2].start).toBe(true);
  });

  it("two open times are enough", async () => {
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    const result = await plan(reading());
    expect(result.options).toHaveLength(2);
    expect(result.linkOnly).toBe(false);
  });

  it("looks two more weeks past a nearly full window", async () => {
    mocks.suggest.mockResolvedValueOnce([slot(15)]).mockResolvedValueOnce([slot(15), slot(22)]);
    const result = await plan(reading());
    expect(mocks.suggest).toHaveBeenCalledTimes(2);
    // third business day from Wed Dec 9 is Mon Dec 14; the seventh is Fri Dec 18; two weeks on is Jan 1
    expect(mocks.suggest.mock.calls[1][0]).toEqual(expect.objectContaining({ dateFrom: "2026-12-14", dateTo: "2027-01-01" }));
    expect(result.options).toHaveLength(2);
  });

  it("offers the link alone when fewer than 2 times are in reach", async () => {
    mocks.suggest.mockResolvedValue([slot(15)]);
    const result = await plan(reading());
    expect(result.linkOnly).toBe(true);
    expect(result.options).toEqual([]);
    expect(result.notice).toBe("Your calendar has fewer than 2 open times in reach, so the draft offers your calendar link instead.");
  });

  it("counters from the day they named, near their time, at least two hours out, without the 3-day lead", async () => {
    mocks.check.mockResolvedValue([{ ref: "P1", start: "x", end: "y", status: "busy" }]);
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    await plan(reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-15", time: "14:00" }] }));
    const call = mocks.suggest.mock.calls[0][0];
    expect(call).toEqual(expect.objectContaining({
      dateFrom: "2026-12-15", dateTo: "2026-12-29", anchor: new Date(NOW.getTime() + 2 * 3600_000),
      startTimes: ["14:00", "14:30", "13:30", "15:00", "13:00", "15:30", "12:30", "16:00", "12:00"],
    }));
    expect(call.minLeadBusinessDays).toBeUndefined();
  });

  it("a counter to a US day off starts that day and moves forward", async () => {
    mocks.check.mockResolvedValue([{ ref: "P1", start: "x", end: "y", status: "outside_usual_hours" }]);
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    await plan(reading({ needs: "answer_their_time", proposed: [{ date: "2027-01-18", time: "14:00" }] }));
    expect(mocks.suggest.mock.calls[0][0]).toEqual(expect.objectContaining({ dateFrom: "2027-01-18", dateTo: "2027-02-01" }));
  });

  it("a counter to a day without a time searches that day's open hours", async () => {
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    await plan(reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-15", time: null }] }));
    const call = mocks.suggest.mock.calls[0][0];
    expect(call.dateFrom).toBe("2026-12-15");
    expect(call.startTimes).toBeUndefined();
  });

  it("searches again without the nearby times when a counter finds fewer than 2", async () => {
    mocks.check.mockResolvedValue([{ ref: "P1", start: "x", end: "y", status: "busy" }]);
    mocks.suggest.mockResolvedValueOnce([slot(15)]).mockResolvedValueOnce([slot(15), slot(16)]);
    const result = await plan(reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-15", time: "14:00" }] }));
    expect(mocks.suggest).toHaveBeenCalledTimes(2);
    expect(mocks.suggest.mock.calls[1][0].startTimes).toBeUndefined();
    expect(result.options).toHaveLength(2);
  });

  it("accepting their time needs no options", async () => {
    mocks.check.mockResolvedValue([{ ref: "P1", start: "x", end: "y", status: "free" }]);
    const result = await plan(reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-15", time: "14:00" }] }));
    expect(result.options).toEqual([]);
    expect(result.linkOnly).toBe(false);
    expect(result.bookingLink).toBe(LINK);
    expect(result.theirTimes).toHaveLength(1);
    expect(mocks.suggest).not.toHaveBeenCalled();
  });

  it("lunch uses meal start times and in-person mode", async () => {
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    const result = await plan(reading({ meal: "lunch" }));
    expect(mocks.suggest).toHaveBeenCalledWith(expect.objectContaining({ startTimes: ["12:00", "12:30", "13:00"], meetingMode: "in_person" }));
    expect(result.meetingMode).toBe("in_person");
  });

  it("uses a named window, never earlier than the third business day", async () => {
    mocks.suggest.mockResolvedValue([slot(21), slot(22)]);
    await plan(reading({ window: { from: "2026-12-21", to: null, timeFrom: "13:00", timeTo: "17:00", weekdays: [2, 3] } }));
    expect(mocks.suggest.mock.calls[0][0]).toEqual(expect.objectContaining({
      dateFrom: "2026-12-21", dateTo: "2026-12-27", timeFrom: "13:00", timeTo: "17:00", weekdays: [2, 3],
    }));
  });

  it("never searches a weekend day the email names", async () => {
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    const named = (weekdays: number[]) => reading({ window: { from: "2026-12-21", to: null, timeFrom: null, timeTo: null, weekdays } });
    await plan(named([6]));
    expect(mocks.suggest.mock.calls[0][0]).not.toHaveProperty("weekdays");
    await plan(named([1, 6]));
    expect(mocks.suggest.mock.calls[1][0].weekdays).toEqual([1]);
  });

  it("a window with only an end starts at the third business day", async () => {
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    await plan(reading({ window: { from: null, to: "2026-12-20", timeFrom: null, timeTo: null, weekdays: [] } }));
    expect(mocks.suggest.mock.calls[0][0]).toEqual(expect.objectContaining({ dateFrom: "2026-12-14", dateTo: "2026-12-20" }));
  });

  it("picks the type from the reading, then the conversation's words, then the default, and uses its link", async () => {
    const base = { durationMinutes: 30 as const, isDefault: false, enabled: true };
    const profiles: MeetingTypeProfile[] = [
      { ...base, id: "intro", name: "Intro", meetingMode: "zoom", bookingLink: "https://cal.example.com/a", keywords: [], isDefault: true },
      { ...base, id: "lunch", name: "Lunch", meetingMode: "in_person", bookingLink: "https://cal.example.com/b", keywords: ["lunch"] },
      { ...base, id: "consult", name: "Consult", meetingMode: "zoom", bookingLink: "", keywords: ["consulting"], durationMinutes: 60 },
    ];
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    const a = await plan(reading({ meetingTypeId: "consult" }), { profiles });
    expect(a.profile.id).toBe("consult");
    expect(a.bookingLink).toBe(LINK);
    const b = await plan(reading(), { profiles, conversationText: "Can we do lunch next week?" });
    expect(b.profile.id).toBe("lunch");
    expect(b.bookingLink).toBe("https://cal.example.com/b");
    const c = await plan(reading(), { profiles, conversationText: "hello" });
    expect(c.profile.id).toBe("intro");
    expect(c.bookingLink).toBe("https://cal.example.com/a");
  });

  it("dates more than three months out get the link alone", async () => {
    const result = await plan(reading({ window: { from: "2027-03-15", to: null, timeFrom: null, timeTo: null, weekdays: [] } }));
    expect(result.linkOnly).toBe(true);
    expect(result.notice).toBe("They asked about dates more than three months out, so the draft offers your calendar link instead.");
    expect(mocks.suggest).not.toHaveBeenCalled();
  });

  it("with no calendar link and a full calendar, offers nothing and says why", async () => {
    mocks.suggest.mockResolvedValue([slot(15)]);
    const profiles = defaultMeetingTypeProfiles("").map((p) => ({ ...p, bookingLink: "" }));
    const result = await plan(reading(), { profiles, defaultBookingLink: "" });
    expect(result.bookingLink).toBe("");
    expect(result.options).toEqual([]);
    expect(result.linkOnly).toBe(false);
    expect(result.notice).toBe("Motion couldn't find 2 open times to offer and this meeting type has no calendar link, so the draft offers no times.");
  });

  it("with no calendar link but open times, offers the times", async () => {
    mocks.suggest.mockResolvedValue([slot(15), slot(16)]);
    const profiles = defaultMeetingTypeProfiles("").map((p) => ({ ...p, bookingLink: "" }));
    const result = await plan(reading(), { profiles, defaultBookingLink: "" });
    expect(result.options).toHaveLength(2);
    expect(result.notice).toBeUndefined();
  });

  it("does nothing for replies that need no times", async () => {
    const result = await plan(reading({ needs: "none" }));
    expect(result.options).toEqual([]);
    expect(mocks.suggest).not.toHaveBeenCalled();
  });
});

describe("formatSlotLabel", () => {
  it("formats times in his zone with its abbreviation", () => {
    expect(formatSlotLabel("2026-12-16T15:00:00.000Z", "America/New_York")).toBe("Wednesday, Dec 16 at 10:00 AM EST");
    expect(formatSlotLabel("2027-03-16T14:00:00.000Z", "America/New_York")).toBe("Tuesday, Mar 16 at 10:00 AM EDT");
  });
});
