import type { BriefingData } from "@/lib/briefing";

type BriefingEvent = BriefingData["calendar"]["events"][number];

/** A meeting as the schedule strip draws it. `minutes` is its length, null when the calendar gave no end. */
export interface ScheduleItem {
  id: string;
  title: string;
  time: string;
  startIso: string;
  endIso: string | null;
  minutes: number | null;
  attendees: string[];
}

/**
 * What the schedule strip at the top of Home shows. `unavailable` is a calendar
 * that could not be read; it must never pass for an empty day (`clear`) or a
 * finished one (`done`). `later` is what has yet to start besides the focus, in
 * start order.
 */
export type DaySchedule =
  | { state: "unavailable" }
  | { state: "clear" }
  | { state: "done" }
  | { state: "next"; focus: ScheduleItem; startsIn: number; later: ScheduleItem[] }
  | { state: "now"; focus: ScheduleItem; endsIn: number | null; later: ScheduleItem[] };

const MINUTE_MS = 60_000;

/** An instant in ms; null when missing or unreadable, so a bad string can't put NaN in a countdown. */
function instant(iso: string | null): number | null {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

interface Slot {
  item: ScheduleItem;
  start: number;
  end: number | null;
}

/** The event on the timeline, or null if it doesn't count: all-day, a hold, declined, or no readable start. */
function toSlot(event: BriefingEvent): Slot | null {
  const start = instant(event.startIso);
  if (!event.startIso || start === null || event.isHold || event.declined) return null;
  const end = instant(event.endIso);
  return {
    start,
    end,
    item: {
      id: event.id,
      title: event.title,
      time: event.time,
      startIso: event.startIso,
      endIso: event.endIso,
      minutes: end === null ? null : Math.round((end - start) / MINUTE_MS),
      attendees: event.attendees,
    },
  };
}

/** Whole minutes until `ms`, rounded up so the last seconds still read as a minute. */
const minutesUntil = (ms: number, now: number) => Math.ceil((ms - now) / MINUTE_MS);

/** When a meeting is over; one with no end never is. */
const endOf = (slot: Slot) => slot.end ?? Infinity;

/**
 * The strip's one focus: the meeting in progress, else the next one to start.
 * Availability comes from `failed`, never from `calendar.total`, because a
 * failed read leaves the calendar empty. A timed event with no end is treated as
 * running on once it starts, so it is never "done".
 */
export function buildDaySchedule(
  data: Pick<BriefingData, "calendar" | "failed">,
  now: Date
): DaySchedule {
  if (data.failed.includes("calendar")) return { state: "unavailable" };

  const at = now.getTime();
  const slots = data.calendar.events
    .flatMap((event) => toSlot(event) ?? [])
    .sort((a, b) => a.start - b.start);
  if (!slots.length) return { state: "clear" };

  const running = slots.filter((slot) => slot.start <= at && at < endOf(slot));
  const upcoming = slots.filter((slot) => slot.start > at);

  if (running.length) {
    // Several at once: the one over soonest, since it's the one to wrap up first.
    const focus = running.reduce((soonest, slot) => (endOf(slot) < endOf(soonest) ? slot : soonest));
    return {
      state: "now",
      focus: focus.item,
      endsIn: focus.end === null ? null : minutesUntil(focus.end, at),
      later: upcoming.map((slot) => slot.item),
    };
  }

  const [first, ...rest] = upcoming;
  if (first) {
    return {
      state: "next",
      focus: first.item,
      startsIn: minutesUntil(first.start, at),
      later: rest.map((slot) => slot.item),
    };
  }

  return { state: "done" };
}

/** "1 minute", "40 minutes", "1 hr", "1 hr 35 min". */
export function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

/** "Kevin Lin & Sam Rivera", "Kevin Lin, Sam Rivera & Priya Raman", and from four up, "Kevin Lin, Sam Rivera & 3 others". */
export function attendeeLine(names: string[]): string {
  if (names.length > 3) return `${names[0]}, ${names[1]} & ${names.length - 2} others`;
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}
