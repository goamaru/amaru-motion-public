import { currentTime } from "@/lib/draft-replay";
import { listEvents } from "@/lib/google-calendar";
import type { calendar_v3 } from "googleapis";
import type { MeetingMode } from "@/lib/types";
import {
  getSchedulingTimeZone,
  toBusyIntervals,
  workingWindowInZone,
} from "@/lib/calendar-busy";
import {
  DEFAULT_TIME_ZONE,
  zonedDateParts,
  zonedDateTimeToDate,
} from "@/lib/time-zones";
import { isUsDayOff } from "@/lib/us-holidays";

export interface HoldSuggestion {
  start: string;
  end: string;
  protectedStart?: string;
  protectedEnd?: string;
}

export interface BusyInterval {
  start: number;
  end: number;
}

export function nextBusinessDays(
  anchor: Date,
  count: number,
  timeZone = DEFAULT_TIME_ZONE,
  skipFirst = 0
): Date[] {
  const days: Date[] = [];
  const { year, month, day } = zonedDateParts(anchor, timeZone);
  const cursor = new Date(Date.UTC(year, month - 1, day));
  let remainingToSkip = Math.max(0, skipFirst);

  while (days.length < count) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) continue;
    // A holiday is no business day: never offered, never counted as runway.
    if (isUsDayOff(cursor.toISOString().slice(0, 10))) continue;
    if (remainingToSkip > 0) {
      remainingToSkip--;
      continue;
    }
    days.push(
      zonedDateTimeToDate(
        {
          year: cursor.getUTCFullYear(),
          month: cursor.getUTCMonth() + 1,
          day: cursor.getUTCDate(),
          hour: 12,
        },
        timeZone
      )
    );
  }

  return days;
}

/** Minutes kept clear on each side of an existing meeting. */
const BUFFER_MINUTES = 15;

export function openWindows(
  dayStart: Date,
  dayEnd: Date,
  intervals: BusyInterval[],
  minDurationMinutes: number,
  bufferMinutes = BUFFER_MINUTES
): HoldSuggestion[] {
  const minDurationMs = minDurationMinutes * 60 * 1000;
  const bufferMs = bufferMinutes * 60 * 1000;
  const startMs = dayStart.getTime();
  const endMs = dayEnd.getTime();
  const busy = intervals
    .map((interval) => ({
      start: Math.max(startMs, interval.start - bufferMs),
      end: Math.min(endMs, interval.end + bufferMs),
    }))
    .filter((interval) => interval.end > startMs && interval.start < endMs)
    .sort((a, b) => a.start - b.start);

  const merged: BusyInterval[] = [];
  for (const interval of busy) {
    const previous = merged.at(-1);
    if (previous && interval.start <= previous.end) {
      previous.end = Math.max(previous.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }

  const windows: HoldSuggestion[] = [];
  let cursor = startMs;
  for (const interval of merged) {
    if (interval.start - cursor >= minDurationMs) {
      windows.push({
        start: new Date(cursor).toISOString(),
        end: new Date(interval.start).toISOString(),
      });
    }
    cursor = Math.max(cursor, interval.end);
  }
  if (endMs - cursor >= minDurationMs) {
    windows.push({
      start: new Date(cursor).toISOString(),
      end: new Date(endMs).toISOString(),
    });
  }

  return windows;
}

function eventIntervals(
  events: calendar_v3.Schema$Event[],
  dayStart: Date,
  dayEnd: Date,
  timeZone: string
): BusyInterval[] {
  return toBusyIntervals(events, { dayStart, dayEnd, timeZone }).map((event) => ({
    start: event.start.getTime(),
    end: event.end.getTime(),
  }));
}

/**
 * Business days between "now" and the first day worth offering. Prospects
 * need runway to read the email and reply before the slot arrives, so holds
 * default to landing 3–7 business days out (lead 3, window 5) instead of
 * crowding tomorrow.
 */
export const DEFAULT_MIN_LEAD_BUSINESS_DAYS = 3;
export const DEFAULT_BUSINESS_DAY_WINDOW = 5;

export async function suggestCalendarHolds(options: {
  anchor?: Date;
  /** Size of the search window, in business days, starting at the lead. */
  businessDays?: number;
  /** First business day eligible for a hold: 1 = tomorrow, 3 = default. */
  minLeadBusinessDays?: number;
  count?: number;
  durationMinutes?: number;
  distinctDaysOnly?: boolean;
  meetingMode?: MeetingMode;
  timeZone?: string;
  /** Inclusive local date range, overriding the default business-day window. */
  dateFrom?: string;
  dateTo?: string;
  /** Bounds for the visible meeting; travel may extend beyond these. */
  timeFrom?: string;
  timeTo?: string;
  /**
   * Offer only these local start times ("HH:mm"), in order of preference: a
   * meal's usual times. The search covers the hours they need, before 9 or
   * after 5 included.
   */
  startTimes?: readonly string[];
  weekdays?: number[];
} = {}): Promise<HoldSuggestion[]> {
  const anchor = options.anchor ?? currentTime();
  const businessDays = Math.min(
    Math.max(options.businessDays ?? DEFAULT_BUSINESS_DAY_WINDOW, 1),
    10
  );
  const minLeadBusinessDays = Math.min(
    Math.max(options.minLeadBusinessDays ?? DEFAULT_MIN_LEAD_BUSINESS_DAYS, 1),
    10
  );
  const count = Math.min(Math.max(options.count ?? 3, 1), 10);
  const durationMinutes = Math.min(
    Math.max(options.durationMinutes ?? 30, 15),
    8 * 60
  );
  const distinctDaysOnly = options.distinctDaysOnly ?? false;
  const meetingMode = options.meetingMode ?? "zoom";
  const minuteMs = 60 * 1000;
  const durationMs = durationMinutes * minuteMs;
  const protectedDurationMinutes = meetingMode === "in_person" ? 180 : durationMinutes;
  const protectedDurationMs = protectedDurationMinutes * minuteMs;
  const timeZone = options.timeZone ?? (await getSchedulingTimeZone());
  let dates = nextBusinessDays(
    anchor,
    businessDays,
    timeZone,
    minLeadBusinessDays - 1
  );
  if (options.dateFrom || options.dateTo) {
    const from = new Date(options.dateFrom + "T12:00:00Z");
    const to = new Date(options.dateTo + "T12:00:00Z");
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) ||
      from.toISOString().slice(0, 10) !== options.dateFrom || to.toISOString().slice(0, 10) !== options.dateTo ||
      to < from || to.getTime() - from.getTime() > 62 * 86400000) {
      throw new Error("Choose a valid date range of up to two months");
    }
    dates = [];
    for (const cursor = new Date(from); cursor <= to; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      if (!(options.weekdays ?? [1, 2, 3, 4, 5]).includes(cursor.getUTCDay())) continue;
      // A window leaves its holidays out: "the week after Christmas" ends on
      // New Year's Day, and "a Thursday or Friday next week" may be
      // Thanksgiving and the day after.
      if (isUsDayOff(cursor.toISOString().slice(0, 10))) continue;
      dates.push(zonedDateTimeToDate({
        year: cursor.getUTCFullYear(), month: cursor.getUTCMonth() + 1, day: cursor.getUTCDate(), hour: 12,
      }, timeZone));
    }
  } else if (options.weekdays) {
    dates = dates.filter((date) => {
      const parts = zonedDateParts(date, timeZone);
      return options.weekdays!.includes(new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay());
    });
  }
  for (const time of [options.timeFrom, options.timeTo]) {
    if (time !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Use HH:mm for meeting time bounds");
  }
  if (options.timeFrom && options.timeTo && options.timeFrom >= options.timeTo) throw new Error("Meeting time bounds are reversed");
  if (options.startTimes?.some((time) => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new Error("Use HH:mm for meeting start times");
  if (options.startTimes?.length === 0) return [];

  const travelBefore = meetingMode === "in_person" ? 60 * minuteMs : 0;
  const bufferMs = BUFFER_MINUTES * minuteMs;
  const dailyCandidates: HoldSuggestion[][] = [];
  // A month-long request need not fan out dozens of Calendar calls. Stop as
  // soon as enough distinct dates are available.
  for (const date of dates) {
      const parts = zonedDateParts(date, timeZone);
      const atTime = (value: string) => {
        const [hour, minute] = value.split(":").map(Number);
        return zonedDateTimeToDate({ ...parts, hour, minute }, timeZone).getTime();
      };
      const fixedStarts = options.startTimes?.map(atTime);
      // Fixed times search exactly the hours they protect, plus the buffer so
      // a meeting just outside them still counts.
      const { start: dayStart, end: dayEnd } = fixedStarts
        ? {
            start: new Date(Math.min(...fixedStarts) - travelBefore - bufferMs),
            end: new Date(Math.max(...fixedStarts) - travelBefore + protectedDurationMs + bufferMs),
          }
        : workingWindowInZone(date, timeZone);
      const events = await listEvents(dayStart, dayEnd);
      const windows = openWindows(
        dayStart,
        dayEnd,
        eventIntervals(events, dayStart, dayEnd, timeZone),
        protectedDurationMinutes
      );
      const suggestion = (start: number): HoldSuggestion => {
        const protectedStart = start - travelBefore;
        return {
          start: new Date(start).toISOString(),
          end: new Date(start + durationMs).toISOString(),
          ...(meetingMode === "in_person" ? {
            protectedStart: new Date(protectedStart).toISOString(),
            protectedEnd: new Date(protectedStart + protectedDurationMs).toISOString(),
          } : {}),
        };
      };
      const candidates = fixedStarts
        // Options on one day never overlap, as two windows' options cannot.
        ? fixedStarts.reduce<number[]>((kept, start) => {
          const protectedStart = start - travelBefore;
          const protectedEnd = protectedStart + protectedDurationMs;
          const open = windows.some((window) => Date.parse(window.start) <= protectedStart &&
            protectedEnd <= Date.parse(window.end));
          const overlaps = kept.some((other) => other - travelBefore < protectedEnd &&
            protectedStart < other - travelBefore + protectedDurationMs);
          if (!open || overlaps || protectedStart < anchor.getTime() ||
            (options.timeFrom && start < atTime(options.timeFrom)) ||
            (options.timeTo && start + durationMs > atTime(options.timeTo))) return kept;
          return [...kept, start];
        }, []).map(suggestion)
        : windows.flatMap((window) => {
          const start = Math.max(Date.parse(window.start) + travelBefore,
            options.timeFrom ? atTime(options.timeFrom) : -Infinity,
            anchor.getTime() + travelBefore);
          const protectedEnd = start - travelBefore + protectedDurationMs;
          if (protectedEnd > Date.parse(window.end) ||
            (options.timeTo && start + durationMs > atTime(options.timeTo))) return [];
          return [suggestion(start)];
        });
      dailyCandidates.push(candidates);
      if (dailyCandidates.filter((day) => day.length > 0).length >= count) break;
  }

  // Spread suggestions across days first, then use additional windows if the
  // caller asks for more than one option per day.
  const suggestions: HoldSuggestion[] = [];
  for (const candidates of dailyCandidates) {
    if (candidates[0]) suggestions.push(candidates[0]);
    if (suggestions.length === count) return suggestions;
  }
  if (distinctDaysOnly) return suggestions;

  for (const candidates of dailyCandidates) {
    for (const candidate of candidates.slice(1)) {
      suggestions.push(candidate);
      if (suggestions.length === count) return suggestions;
    }
  }

  return suggestions;
}
