import { describe, expect, it } from "vitest";
import type { BriefingData } from "@/lib/briefing";
import {
  attendeeLine,
  buildDaySchedule,
  minutesLabel,
  type DaySchedule,
  type ScheduleItem,
} from "@/lib/home/day-schedule";

type BriefingEvent = BriefingData["calendar"]["events"][number];

// The fixture day is Eastern time. Every instant carries its offset,
// so the zone the tests run in never matters.
const iso = (clock: string) => `2026-10-22T${clock}:00-04:00`;
const at = (clock: string) => new Date(iso(clock));
const solo = { attendees: [], declined: false };

const officeDay: BriefingEvent = {
  id: "office",
  time: "All day",
  title: "Office day",
  startIso: null,
  endIso: null,
  ...solo,
};
const planning: BriefingEvent = {
  id: "planning",
  time: "10:00 AM",
  title: "Planning meeting",
  startIso: iso("10:00"),
  endIso: iso("10:30"),
  attendees: ["Kevin Lin", "Sam Rivera"],
  declined: false,
};
const hold: BriefingEvent = {
  id: "hold",
  time: "11:00 AM",
  title: "Hold - Eastgate",
  isHold: true,
  startIso: iso("11:00"),
  endIso: iso("11:30"),
  ...solo,
};
const demo: BriefingEvent = {
  id: "demo",
  time: "12:00 PM",
  title: "Vendor demo",
  startIso: iso("12:00"),
  endIso: iso("12:30"),
  attendees: [],
  declined: true,
};
const proposal: BriefingEvent = {
  id: "proposal",
  time: "1:00 PM",
  title: "Proposal work",
  startIso: iso("13:00"),
  endIso: iso("13:45"),
  ...solo,
};

const day = [officeDay, planning, hold, demo, proposal];

/** A timed event on the fixture day, titled by its id. */
function timed(
  id: string,
  from: string,
  to: string | null,
  extra: Partial<BriefingEvent> = {}
): BriefingEvent {
  return { id, time: from, title: id, startIso: iso(from), endIso: to && iso(to), ...solo, ...extra };
}

function calendar(events: BriefingEvent[], failed: BriefingData["failed"] = []) {
  return { calendar: { total: events.length, events }, failed };
}

/** Narrows a schedule to the state a test expects, failing it if the strip is in another. */
function expectState<S extends DaySchedule["state"]>(schedule: DaySchedule, state: S) {
  expect(schedule.state).toBe(state);
  return schedule as Extract<DaySchedule, { state: S }>;
}

const titles = (items: ScheduleItem[]) => items.map((item) => item.title);

describe("buildDaySchedule", () => {
  it("is unavailable when the calendar failed", () => {
    // A failed read leaves the briefing's calendar empty, so only `failed` tells it from a free day.
    expect(buildDaySchedule(calendar([], ["calendar"]), at("09:20"))).toEqual({ state: "unavailable" });
  });

  it("is clear, not unavailable, when the calendar loaded and is empty", () => {
    expect(buildDaySchedule(calendar([]), at("09:20"))).toEqual({ state: "clear" });
  });

  it("does not mind when another source failed", () => {
    const schedule = buildDaySchedule(calendar(day, ["email", "tasks", "holds", "crm"]), at("09:20"));

    expect(expectState(schedule, "next").focus.title).toBe("Planning meeting");
  });

  it("is clear when only all-day events and holds are on the calendar", () => {
    expect(buildDaySchedule(calendar([officeDay, hold]), at("09:20"))).toEqual({ state: "clear" });
  });

  it("is clear when the only timed meeting was declined", () => {
    expect(buildDaySchedule(calendar([officeDay, demo]), at("09:20"))).toEqual({ state: "clear" });
  });

  it("shows the next meeting and how long until it starts", () => {
    const next = expectState(buildDaySchedule(calendar(day), at("09:20")), "next");

    expect(next.focus).toEqual({
      id: "planning",
      title: "Planning meeting",
      time: "10:00 AM",
      startIso: iso("10:00"),
      endIso: iso("10:30"),
      minutes: 30,
      attendees: ["Kevin Lin", "Sam Rivera"],
    });
    expect(next.startsIn).toBe(40);
    expect(titles(next.later)).toEqual(["Proposal work"]);
  });

  it("shows a meeting in progress with the minutes left", () => {
    const now = expectState(buildDaySchedule(calendar(day), at("10:10")), "now");

    expect(now.focus.title).toBe("Planning meeting");
    expect(now.endsIn).toBe(20);
    expect(titles(now.later)).toEqual(["Proposal work"]);
  });

  it("never offers a hold or a declined meeting as up next", () => {
    const next = expectState(buildDaySchedule(calendar(day), at("10:45")), "next");

    expect(next.focus.title).toBe("Proposal work");
    expect(next.startsIn).toBe(135);
    expect(next.later).toEqual([]);
  });

  it("is done after the last meeting ends", () => {
    expect(buildDaySchedule(calendar(day), at("14:00"))).toEqual({ state: "done" });
  });

  it("counts a meeting as started at its start and over at its end", () => {
    const atStart = expectState(buildDaySchedule(calendar(day), at("10:00")), "now");
    const atEnd = expectState(buildDaySchedule(calendar(day), at("10:30")), "next");

    expect(atStart.endsIn).toBe(30);
    expect(atEnd.focus.title).toBe("Proposal work");
    expect(buildDaySchedule(calendar(day), at("13:45"))).toEqual({ state: "done" });
  });

  it("rounds the minutes up, so the last seconds still read as a minute", () => {
    const beforeStart = expectState(buildDaySchedule(calendar(day), new Date("2026-10-22T09:59:30-04:00")), "next");
    const beforeEnd = expectState(buildDaySchedule(calendar(day), new Date("2026-10-22T10:29:10-04:00")), "now");

    expect(beforeStart.startsIn).toBe(1);
    expect(beforeEnd.endsIn).toBe(1);
  });

  it("puts the meeting that ends first in focus when several are in progress", () => {
    const events = [timed("block", "09:00", "12:00"), timed("standup", "10:00", "10:30")];

    expect(expectState(buildDaySchedule(calendar(events), at("10:10")), "now").focus.id).toBe("standup");
    expect(expectState(buildDaySchedule(calendar([...events].reverse()), at("10:10")), "now").focus.id).toBe("standup");
  });

  it("lists under later only what has yet to start", () => {
    // The standup inside the morning block is over by 10:50; it is neither now nor later.
    const events = [timed("block", "09:00", "12:00"), timed("standup", "09:30", "09:45"), timed("review", "14:00", "14:30"), timed("call", "15:00", "15:30")];
    const now = expectState(buildDaySchedule(calendar(events), at("10:50")), "now");

    expect(now.focus.id).toBe("block");
    expect(titles(now.later)).toEqual(["review", "call"]);
    // However they arrive, later runs in start order.
    expect(titles(expectState(buildDaySchedule(calendar([...events].reverse()), at("10:50")), "now").later)).toEqual(["review", "call"]);
  });

  it("keeps a meeting booked at the same time as the next one in later", () => {
    const events = [timed("first", "10:00", "10:30"), timed("clash", "10:00", "11:00"), timed("after", "11:30", "12:00")];
    const next = expectState(buildDaySchedule(calendar(events), at("09:20")), "next");

    expect(next.focus.id).toBe("first");
    expect(titles(next.later)).toEqual(["clash", "after"]);
  });

  it("does not depend on the order the events arrive in", () => {
    const reversed = [...day].reverse();

    for (const clock of ["09:20", "10:10", "10:45", "14:00"]) {
      expect(buildDaySchedule(calendar(reversed), at(clock))).toEqual(buildDaySchedule(calendar(day), at(clock)));
    }
  });

  it("treats a timed event with no end as running on from its start", () => {
    const events = [timed("open", "10:00", null)];
    const next = expectState(buildDaySchedule(calendar(events), at("09:20")), "next");
    const now = expectState(buildDaySchedule(calendar(events), at("10:10")), "now");

    expect(next.focus.minutes).toBeNull();
    expect(next.focus.endIso).toBeNull();
    expect(now.endsIn).toBeNull();
    expect(buildDaySchedule(calendar(events), at("16:00")).state).toBe("now");
  });

  it("gives a meeting's length in whole minutes", () => {
    const odd = timed("odd", "10:00", "10:30", { endIso: "2026-10-22T10:30:20-04:00" });

    expect(expectState(buildDaySchedule(calendar([odd]), at("09:20")), "next").focus.minutes).toBe(30);
  });

  it("ignores an event whose start cannot be read", () => {
    const broken = timed("broken", "10:00", "10:30", { startIso: "sometime after lunch" });

    expect(buildDaySchedule(calendar([officeDay, broken]), at("09:20"))).toEqual({ state: "clear" });
  });
});

describe("minutesLabel", () => {
  it.each([
    [1, "1 minute"],
    [40, "40 minutes"],
    [59, "59 minutes"],
    [60, "1 hr"],
    [61, "1 hr 1 min"],
    [95, "1 hr 35 min"],
    [120, "2 hr"],
  ])("reads %i as %s", (minutes, label) => {
    expect(minutesLabel(minutes)).toBe(label);
  });
});

describe("attendeeLine", () => {
  const guests = ["Kevin Lin", "Sam Rivera", "Priya Raman", "Dana Cole", "Omar Reyes"];

  it("is empty with nobody else invited", () => {
    expect(attendeeLine([])).toBe("");
  });

  it("names one guest", () => {
    expect(attendeeLine(guests.slice(0, 1))).toBe("Kevin Lin");
  });

  it("joins two guests with an ampersand", () => {
    expect(attendeeLine(guests.slice(0, 2))).toBe("Kevin Lin & Sam Rivera");
  });

  it("names three guests", () => {
    expect(attendeeLine(guests.slice(0, 3))).toBe("Kevin Lin, Sam Rivera & Priya Raman");
  });

  it("names two guests and counts the rest from four up", () => {
    expect(attendeeLine(guests.slice(0, 4))).toBe("Kevin Lin, Sam Rivera & 2 others");
    expect(attendeeLine(guests)).toBe("Kevin Lin, Sam Rivera & 3 others");
  });
});
