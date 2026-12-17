import { describe, expect, it } from "vitest";
import type { BriefingData } from "@/lib/briefing";
import { isBriefingMeeting, isHoldTitle, nextBriefingMeeting } from "@/lib/briefing-meetings";
import { buildSpokenBriefing } from "@/lib/kitt-coaching";

type BriefingEvent = BriefingData["calendar"]["events"][number];

// Nothing here looks at who is in the meeting.
const solo = { attendees: [], declined: false };

// A morning in Eastern time, in the order Google returns it: all-day first.
const events: BriefingEvent[] = [
  { id: "home", time: "All day", title: "Home", startIso: null, endIso: null, ...solo },
  {
    id: "block",
    time: "8:30 AM",
    title: "Marketing block",
    startIso: "2026-10-07T08:30:00-04:00",
    endIso: "2026-10-07T09:30:00-04:00",
    ...solo,
  },
  {
    id: "hold",
    time: "9:45 AM",
    title: "Hold - Prospect intro",
    isHold: true,
    startIso: "2026-10-07T09:45:00-04:00",
    endIso: "2026-10-07T10:00:00-04:00",
    ...solo,
  },
  {
    id: "call",
    time: "10:00 AM",
    title: "Client call",
    startIso: "2026-10-07T10:00:00-04:00",
    endIso: "2026-10-07T10:30:00-04:00",
    ...solo,
  },
];

describe("nextBriefingMeeting", () => {
  it("skips the all-day marker for the first meeting not yet started", () => {
    const at820 = new Date("2026-10-07T12:20:00Z");

    expect(nextBriefingMeeting(events, at820)?.id).toBe("block");
  });

  it("moves past a meeting once it starts, and passes over holds", () => {
    const at840 = new Date("2026-10-07T12:40:00Z");

    expect(nextBriefingMeeting(events, at840)?.id).toBe("call");
  });

  it("has nothing left once every meeting has started", () => {
    const at1100 = new Date("2026-10-07T15:00:00Z");

    expect(nextBriefingMeeting(events, at1100)).toBeUndefined();
  });
});

describe("isBriefingMeeting", () => {
  it("counts timed events that are not holds", () => {
    expect(events.filter(isBriefingMeeting).map((event) => event.id)).toEqual([
      "block",
      "call",
    ]);
  });
});

describe("isHoldTitle", () => {
  // Real meetings the old substring test took for holds, so they dropped off the day.
  it.each([
    "Stakeholder sync",
    "Coffee with Holden",
    "Household budget",
    "Threshold review",
    "Acme Holdings intro call",
  ])("does not read %j as a hold", (title) => {
    expect(isHoldTitle(title)).toBe(false);
  });

  it.each([
    "Hold - Eastgate",
    "Holds for Friday",
    "tentative hold",
    // What Motion writes itself: hold-manager.ts (plain and in-person) and the sent-mail scan.
    "⏳ HOLD: Morgan Chen",
    "⏳ IN PERSON HOLD: Morgan Chen",
    "HOLD: Morgan Chen",
  ])("reads %j as a hold", (title) => {
    expect(isHoldTitle(title)).toBe(true);
  });
});

describe("buildSpokenBriefing", () => {
  const data: BriefingData = {
    greeting: "Good morning",
    date: "Wednesday, October 7",
    timeZone: "America/New_York",
    todayKey: "2026-10-07",
    failed: [],
    calendar: { total: events.length, events },
    emails: { unread: 0, items: [] },
    tasks: { total: 0, unscheduledCount: 0, items: [] },
    holds: { pending: 0, items: [] },
  };

  it("announces the next timed meeting rather than the all-day marker", () => {
    const text = buildSpokenBriefing(data, new Date("2026-10-07T12:20:00Z"));

    expect(text).toContain("You have 2 meetings today.");
    expect(text).toContain("Your next meeting is Marketing block at 8:30 AM.");
    expect(text).not.toContain("Home");
  });
});
