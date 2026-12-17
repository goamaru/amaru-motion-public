import { describe, it, expect } from "vitest";
import {
  computeDueAnnouncements,
  type AnnouncementEvent,
} from "../voice-announcements";

// Fixed clock stub so text assertions are timezone-independent.
const fmt = () => "2 PM";
const opts = { formatClock: fmt };

// Meeting: 14:00 → 15:00 UTC.
const meeting: AnnouncementEvent = {
  id: "ev1",
  title: "Client sync",
  startIso: "2026-07-23T14:00:00.000Z",
  endIso: "2026-07-23T15:00:00.000Z",
};

const at = (iso: string) => new Date(iso);
const none: ReadonlySet<string> = new Set();
const keys = (evs: AnnouncementEvent[], now: Date, fired = none) =>
  computeDueAnnouncements(evs, now, fired, opts).map((d) => d.key);

describe("computeDueAnnouncements — start boundaries", () => {
  it("fires 5-minutes-before-start at that boundary", () => {
    const due = computeDueAnnouncements([meeting], at("2026-07-23T13:55:00Z"), none, opts);
    expect(due).toEqual([{ key: "ev1:start-5", text: "Your 2 PM, Client sync, starts in 5 minutes." }]);
  });

  it("fires the at-start alert at start time (and not the passed 5-min one)", () => {
    const due = computeDueAnnouncements([meeting], at("2026-07-23T14:00:00Z"), none, opts);
    expect(due).toEqual([{ key: "ev1:start-0", text: "Your 2 PM, Client sync, is starting." }]);
  });
});

describe("computeDueAnnouncements — end boundaries", () => {
  it("fires 5-minutes-before-end", () => {
    expect(keys([meeting], at("2026-07-23T14:55:00Z"))).toEqual(["ev1:end-5"]);
  });

  it("fires 1-minute-before-end with singular wording", () => {
    const due = computeDueAnnouncements([meeting], at("2026-07-23T14:59:00Z"), none, opts);
    expect(due).toEqual([{ key: "ev1:end-1", text: "Client sync ends in 1 minute." }]);
  });

  it("does not warn about the end before the meeting has started", () => {
    // A 3-minute meeting: end-5 boundary sits before start.
    const short: AnnouncementEvent = {
      id: "s", title: "Quick", startIso: "2026-07-23T14:00:00Z", endIso: "2026-07-23T14:03:00Z",
    };
    expect(keys([short], at("2026-07-23T13:58:00Z"))).toEqual([]);
  });
});

describe("computeDueAnnouncements — dedup and exclusions", () => {
  it("does not repeat a boundary already fired", () => {
    const fired = new Set(["ev1:start-5"]);
    expect(keys([meeting], at("2026-07-23T13:55:10Z"), fired)).toEqual([]);
  });

  it("ignores Hold blocks", () => {
    const hold: AnnouncementEvent = { ...meeting, id: "h", isHold: true };
    expect(keys([hold], at("2026-07-23T13:55:00Z"))).toEqual([]);
  });

  it("ignores all-day events (no start/end)", () => {
    const allDay: AnnouncementEvent = { id: "a", title: "OOO", startIso: null, endIso: null };
    expect(keys([allDay], at("2026-07-23T13:55:00Z"))).toEqual([]);
  });
});

describe("computeDueAnnouncements — reopened late", () => {
  it("does not replay a start boundary the tab missed", () => {
    // Opened at 14:03 — the at-start window (14:00–14:01:30) has passed.
    expect(keys([meeting], at("2026-07-23T14:03:00Z"))).toEqual([]);
  });

  it("fires nothing once the meeting is over", () => {
    expect(keys([meeting], at("2026-07-23T15:30:00Z"))).toEqual([]);
  });
});
