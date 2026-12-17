import { currentTime } from "@/lib/draft-replay";
import type { calendar_v3 } from "googleapis";
import { listEvents } from "@/lib/google-calendar";
import { getSetting } from "@/lib/settings";
import { SCHEDULING_TIME_ZONE_KEY } from "@/lib/settings-helpers";
import {
  DEFAULT_TIME_ZONE,
  isValidTimeZone,
  timeZoneAbbreviation,
  zonedDateParts,
  zonedDateTimeToDate,
} from "@/lib/time-zones";

/**
 * The single definition of "this time is taken", and the single slot-finding
 * algorithm, for this deployment.
 *
 * The local Motion build learned the hard way that two independent copies of
 * busy/free logic drift apart — fixes land in one and not the other, and the
 * scheduler and the "when am I free?" answer end up disagreeing about the same
 * calendar. Everything here goes through one path.
 */

export const WORK_DAY_START_HOUR = 9;
export const WORK_DAY_END_HOUR = 17;

/**
 * The zone the user schedules in.
 *
 * Never throws: an unreadable or nonsense setting degrades to the default
 * rather than taking down every scheduling surface at once.
 */
export async function getSchedulingTimeZone(): Promise<string> {
  try {
    const raw = (
      await getSetting(SCHEDULING_TIME_ZONE_KEY, DEFAULT_TIME_ZONE)
    ).trim();
    return raw && isValidTimeZone(raw) ? raw : DEFAULT_TIME_ZONE;
  } catch (err) {
    console.error(
      "[calendar-busy] Could not read scheduling_time_zone; using default:",
      err instanceof Error ? err.message : err
    );
    return DEFAULT_TIME_ZONE;
  }
}

/**
 * An instant rendered as a wall clock in the scheduling zone.
 *
 * Everything the assistant reports back to the user goes through this. Passing
 * a raw ISO string instead would render in the *server's* zone — UTC on Vercel
 * — so a 2pm Eastern meeting reads back as "18:00" and the user corrects a
 * booking that was never wrong.
 */
export function formatLocalTime(d: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  return d.toLocaleTimeString("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The working-day window for whatever calendar date `on` falls on **in
 * `timeZone`**.
 *
 * This exists because `Date.setHours(9, 0, 0, 0)` means 9am in the *server's*
 * zone. Vercel functions run in UTC, so that expression yields 5am Eastern and
 * every downstream slot is silently wrong by the UTC offset.
 */
export function workingWindowInZone(
  on: Date,
  timeZone: string
): { start: Date; end: Date } {
  const { year, month, day } = zonedDateParts(on, timeZone);
  return {
    start: zonedDateTimeToDate(
      { year, month, day, hour: WORK_DAY_START_HOUR },
      timeZone
    ),
    end: zonedDateTimeToDate(
      { year, month, day, hour: WORK_DAY_END_HOUR },
      timeZone
    ),
  };
}

/** True when `a` and `b` fall on the same calendar date in `timeZone`. */
export function isSameZonedDay(a: Date, b: Date, timeZone: string): boolean {
  const left = zonedDateParts(a, timeZone);
  const right = zonedDateParts(b, timeZone);
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day
  );
}

export interface BusyInterval {
  start: Date;
  end: Date;
  title: string;
}

/** Midnight to midnight across an all-day event's dates (the end date is exclusive). */
function allDayDates(
  event: calendar_v3.Schema$Event,
  timeZone: string
): { start: Date; end: Date } | null {
  const midnight = (value: string | null | undefined) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
    return match
      ? zonedDateTimeToDate(
          { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), hour: 0 },
          timeZone
        )
      : null;
  };
  const start = midnight(event.start?.date);
  const end = midnight(event.end?.date);
  return start && end && end > start ? { start, end } : null;
}

/**
 * Which events actually consume time on the calendar.
 *
 * Each rule below was derived from real data on this account in the local
 * build:
 *
 * - **Declined meetings do not block.** Recurring invitations that were
 *   declined were still blacking out the same hours every week.
 * - **Free/transparent events do not block.** That is what the flag means.
 * - **Plain all-day events do not block, even when marked opaque.** An all-day
 *   "send out newsletter" is a reminder, not a day-long commitment; treating it
 *   as busy blacked out an entire working day.
 * - **Out-of-office does block**, for the whole window when it is all-day.
 *   Google has a dedicated `eventType` for this, a far better signal than
 *   guessing from transparency or the title.
 * - **Working-location markers never block.** "Home"/"Office" say where you
 *   are, not that you are busy.
 *
 * Given `timeZone`, an all-day out-of-office blocks only its own dates, so a
 * window that runs past midnight (a late dinner) keeps the evening before it.
 */
export function toBusyIntervals(
  events: calendar_v3.Schema$Event[],
  opts: { dayStart: Date; dayEnd: Date; timeZone?: string }
): BusyInterval[] {
  const out: BusyInterval[] = [];

  for (const event of events) {
    if (event.status === "cancelled") continue;
    if (event.eventType === "workingLocation") continue;
    if (event.transparency === "transparent") continue;

    const self = (event.attendees ?? []).find((a) => a.self);
    if (self?.responseStatus === "declined") continue;

    const isOutOfOffice = event.eventType === "outOfOffice";
    const isAllDay = !event.start?.dateTime;

    if (isAllDay) {
      if (!isOutOfOffice) continue;
      const dates = opts.timeZone ? allDayDates(event, opts.timeZone) : null;
      const start = dates && dates.start > opts.dayStart ? dates.start : opts.dayStart;
      const end = dates && dates.end < opts.dayEnd ? dates.end : opts.dayEnd;
      if (end <= start) continue;
      out.push({
        start: new Date(start),
        end: new Date(end),
        title: event.summary ?? "Out of office",
      });
      continue;
    }

    if (!event.end?.dateTime) continue;
    const start = new Date(event.start!.dateTime!);
    const end = new Date(event.end.dateTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
    if (end <= start) continue;

    out.push({ start, end, title: event.summary ?? "(no title)" });
  }

  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

export interface TimeSlot {
  start: Date;
  end: Date;
  durationMinutes: number;
}

/**
 * Open slots between `workStart` and `workEnd`.
 *
 * Callers pass the window explicitly — built by `workingWindowInZone` — so the
 * boundaries are wall-clock times in the user's zone rather than the server's.
 *
 * `notBefore` exists because a cursor starting at the top of the window
 * unconditionally will offer times that have already passed; callers pass the
 * current time when the target day is today and omit it for future days.
 */
export function findOpenSlots(
  events: Array<{ start: Date; end: Date }>,
  workStart: Date,
  workEnd: Date,
  bufferMinutes = 15,
  notBefore?: Date
): TimeSlot[] {
  const sorted = [...events].sort(
    (a, b) => a.start.getTime() - b.start.getTime()
  );

  const slots: TimeSlot[] = [];
  let cursor =
    notBefore && notBefore > workStart ? new Date(notBefore) : new Date(workStart);

  for (const event of sorted) {
    if (event.end <= workStart || event.start >= workEnd) continue;

    const eventStart = event.start < workStart ? workStart : event.start;
    const eventEnd = event.end > workEnd ? workEnd : event.end;

    const slotEnd = new Date(eventStart.getTime() - bufferMinutes * 60 * 1000);

    if (slotEnd > cursor) {
      const duration = (slotEnd.getTime() - cursor.getTime()) / (60 * 1000);
      if (duration >= 15) {
        slots.push({
          start: new Date(cursor),
          end: new Date(slotEnd),
          durationMinutes: Math.floor(duration),
        });
      }
    }

    // max(), not assignment. Events iterate by START time, so with overlapping
    // events a SHORTER one processed later would drag the cursor backwards into
    // a longer event still running — opening a phantom slot and double-booking
    // over it.
    const next = eventEnd.getTime() + bufferMinutes * 60 * 1000;
    if (next > cursor.getTime()) cursor = new Date(next);
  }

  if (cursor < workEnd) {
    const duration = (workEnd.getTime() - cursor.getTime()) / (60 * 1000);
    if (duration >= 15) {
      slots.push({
        start: new Date(cursor),
        end: new Date(workEnd),
        durationMinutes: Math.floor(duration),
      });
    }
  }

  return slots;
}

export interface OpenSlot {
  /** Wall-clock label in the scheduling zone, e.g. "2:00 PM". */
  start: string;
  end: string;
  startIso: string;
  endIso: string;
  durationMinutes: number;
}

export interface OpenSlotsForDay {
  /** e.g. "Thursday, July 24" — rendered in the scheduling zone. */
  dateLabel: string;
  timeZone: string;
  /** e.g. "EDT", so an offered time can say which zone it is in. */
  timeZoneAbbr: string;
  meetingCount: number;
  slots: OpenSlot[];
}

/**
 * Open slots on one calendar day, resolved end to end: zone, window, busy
 * intervals, and wall-clock labels.
 *
 * Shared by the assistant's `find_free_slots` tool and the email drafter, so
 * "when am I free?" and "offer him two times" cannot disagree.
 */
export async function getOpenSlotsForDay(options: {
  on: Date;
  minDurationMinutes?: number;
  now?: Date;
  /**
   * Times the search must reach, such as a dinner hold's evening. Where they
   * fall outside the working day, it stretches past them by the buffer.
   */
  covering?: { start: Date; end: Date };
}): Promise<OpenSlotsForDay> {
  const timeZone = await getSchedulingTimeZone();
  const now = options.now ?? currentTime();
  const bufferMinutes = 15;
  const reach = bufferMinutes * 60 * 1000;
  const workingDay = workingWindowInZone(options.on, timeZone);
  const workStart = options.covering && options.covering.start < workingDay.start
    ? new Date(options.covering.start.getTime() - reach)
    : workingDay.start;
  const workEnd = options.covering && options.covering.end > workingDay.end
    ? new Date(options.covering.end.getTime() + reach)
    : workingDay.end;

  const events = await listEvents(workStart, workEnd);
  const busy = toBusyIntervals(events, { dayStart: workStart, dayEnd: workEnd, timeZone });

  // Only clamp to "now" when the target day is actually today, or every future
  // day would start from the current clock time.
  const notBefore = isSameZonedDay(options.on, now, timeZone) ? now : undefined;

  const minDuration = options.minDurationMinutes ?? 30;
  const slots = findOpenSlots(busy, workStart, workEnd, bufferMinutes, notBefore).filter(
    (slot) => slot.durationMinutes >= minDuration
  );

  const label = (d: Date) =>
    d.toLocaleTimeString("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    });

  return {
    dateLabel: options.on.toLocaleDateString("en-US", {
      timeZone,
      weekday: "long",
      month: "long",
      day: "numeric",
    }),
    timeZone,
    timeZoneAbbr: timeZoneAbbreviation(options.on, timeZone),
    meetingCount: busy.length,
    slots: slots.map((slot) => ({
      start: label(slot.start),
      end: label(slot.end),
      startIso: slot.start.toISOString(),
      endIso: slot.end.toISOString(),
      durationMinutes: slot.durationMinutes,
    })),
  };
}
