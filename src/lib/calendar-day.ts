import { listEvents } from "@/lib/google-calendar";
import {
  findOpenSlots,
  formatLocalTime,
  getSchedulingTimeZone,
  isSameZonedDay,
  toBusyIntervals,
  workingWindowInZone,
} from "@/lib/calendar-busy";
import { mapGoogleCalendarEvent } from "@/lib/calendar-events";
import { timeZoneAbbreviation, zonedDateTimeToDate } from "@/lib/time-zones";
import type { CalendarEvent } from "@/lib/types";

/**
 * One calendar day, answered the way "are you free on the 7th?" needs it:
 * what is on the calendar that day, and where the open windows are.
 *
 * "Open" here is the same definition the hold search and KITT use
 * (`toBusyIntervals` + `findOpenSlots`), so a window the picker offers is a
 * window a hold would also have found — tentative holds count as busy, and
 * declined or free-marked events do not.
 */

export interface OpenWindow {
  start: string;
  end: string;
  /** Wall-clock labels in the scheduling zone, e.g. "9:00 AM". */
  startLabel: string;
  endLabel: string;
  durationMinutes: number;
}

export interface DayAvailability {
  /** The requested "YYYY-MM-DD". */
  date: string;
  /** e.g. "Monday, September 7" — rendered in the scheduling zone. */
  dateLabel: string;
  timeZone: string;
  timeZoneAbbr: string;
  /** Everything on the calendar that day, chronological, cancelled removed. */
  events: CalendarEvent[];
  /** Working-hours gaps of at least `minDurationMinutes`. */
  openWindows: OpenWindow[];
}

export interface DayParts {
  year: number;
  month: number;
  day: number;
}

export function parseDateKey(value: string): DayParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const parts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
  // Round-trip through UTC to reject Feb 30 and friends.
  const probe = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  if (
    probe.getUTCFullYear() !== parts.year ||
    probe.getUTCMonth() !== parts.month - 1 ||
    probe.getUTCDate() !== parts.day
  ) {
    return null;
  }
  return parts;
}

function nextDay(parts: DayParts): DayParts {
  const probe = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return {
    year: probe.getUTCFullYear(),
    month: probe.getUTCMonth() + 1,
    day: probe.getUTCDate(),
  };
}

export async function getDayAvailability(options: {
  date: string;
  minDurationMinutes?: number;
  now?: Date;
}): Promise<DayAvailability> {
  const parts = parseDateKey(options.date);
  if (!parts) {
    throw new Error("date must be YYYY-MM-DD");
  }
  const minDuration = Math.min(
    Math.max(options.minDurationMinutes ?? 30, 15),
    8 * 60
  );
  const now = options.now ?? new Date();
  const timeZone = await getSchedulingTimeZone();

  const dayStart = zonedDateTimeToDate({ ...parts, hour: 0 }, timeZone);
  const dayEnd = zonedDateTimeToDate({ ...nextDay(parts), hour: 0 }, timeZone);
  // Midday is the safe instant for "what date is this" in any zone.
  const midday = zonedDateTimeToDate({ ...parts, hour: 12 }, timeZone);

  const raw = await listEvents(dayStart, dayEnd);
  const live = raw.filter((event) => event.status !== "cancelled");
  const events = live
    .map((event) => mapGoogleCalendarEvent(event))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  const { start: workStart, end: workEnd } = workingWindowInZone(midday, timeZone);
  const busy = toBusyIntervals(live, { dayStart: workStart, dayEnd: workEnd });
  const notBefore = isSameZonedDay(midday, now, timeZone) ? now : undefined;
  const openWindows = findOpenSlots(busy, workStart, workEnd, 15, notBefore)
    .filter((slot) => slot.durationMinutes >= minDuration)
    .map((slot) => ({
      start: slot.start.toISOString(),
      end: slot.end.toISOString(),
      startLabel: formatLocalTime(slot.start, timeZone),
      endLabel: formatLocalTime(slot.end, timeZone),
      durationMinutes: slot.durationMinutes,
    }));

  return {
    date: options.date.trim(),
    dateLabel: midday.toLocaleDateString("en-US", {
      timeZone,
      weekday: "long",
      month: "long",
      day: "numeric",
    }),
    timeZone,
    timeZoneAbbr: timeZoneAbbreviation(midday, timeZone),
    events,
    openWindows,
  };
}
