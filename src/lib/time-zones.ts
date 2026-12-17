/**
 * Timezone primitives for scheduling.
 *
 * Ported from the local Motion build, which computes wall-clock windows with
 * `Date.setHours()` — correct there only because that machine runs in Eastern.
 * This deployment runs on Vercel, where functions execute in UTC, so every
 * wall-clock boundary has to be constructed in an explicit zone instead of
 * inheriting the server's.
 */

export const DEFAULT_TIME_ZONE = "America/New_York";

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
}

export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock reading of `date` as seen in `timeZone`. */
export function zonedDateParts(date: Date, timeZone: string): ZonedDateParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const values = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)])
  );
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour,
    minute: values.minute,
    second: values.second,
  };
}

/**
 * The instant at which `parts` is the wall-clock time in `timeZone`.
 *
 * Converges by comparing the candidate's rendering in the target zone against
 * the requested wall time; the extra passes settle DST boundaries without
 * consulting the server's own zone.
 */
export function zonedDateTimeToDate(
  parts: CalendarDateParts & { hour: number; minute?: number },
  timeZone: string
): Date {
  const targetWallTime = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute ?? 0,
    0
  );
  let candidate = new Date(targetWallTime);

  for (let index = 0; index < 3; index += 1) {
    const rendered = zonedDateParts(candidate, timeZone);
    const renderedWallTime = Date.UTC(
      rendered.year,
      rendered.month - 1,
      rendered.day,
      rendered.hour,
      rendered.minute,
      rendered.second
    );
    const delta = targetWallTime - renderedWallTime;
    if (delta === 0) return candidate;
    candidate = new Date(candidate.getTime() + delta);
  }

  return candidate;
}

export interface ZonedDay {
  /** "YYYY-MM-DD" in `timeZone` — comparable with an all-day event's date. */
  key: string;
  start: Date;
  end: Date;
}

/**
 * The calendar day `on` falls on in `timeZone`, as its date key and the
 * [start, end) instants that bound it.
 *
 * `new Date(y, m, d)` is midnight in the *server's* zone — UTC on Vercel — so a
 * "today" built that way starts and ends at 8pm Eastern (7pm in winter): it
 * drops the evening and drags in the tail of yesterday. The end is the next
 * day's midnight rather than start + 24h, so DST days get their 23 or 25 hours.
 */
export function zonedDay(on: Date, timeZone: string): ZonedDay {
  const { year, month, day } = zonedDateParts(on, timeZone);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return {
    key: `${year}-${pad2(month)}-${pad2(day)}`,
    start: zonedDateTimeToDate({ year, month, day, hour: 0 }, timeZone),
    end: zonedDateTimeToDate(
      {
        year: next.getUTCFullYear(),
        month: next.getUTCMonth() + 1,
        day: next.getUTCDate(),
        hour: 0,
      },
      timeZone
    ),
  };
}

/** Day of week (0 = Sunday) of the calendar date `date` falls on in `timeZone`. */
export function zonedWeekday(date: Date, timeZone: string): number {
  const { year, month, day } = zonedDateParts(date, timeZone);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * The next `count` weekdays at or after `from`, as instants at midday in
 * `timeZone` — midday so the date cannot slip across a boundary when rendered.
 */
export function nextBusinessDays(
  from: Date,
  count: number,
  timeZone: string
): Date[] {
  const out: Date[] = [];
  const { year, month, day } = zonedDateParts(from, timeZone);
  const cursor = new Date(Date.UTC(year, month - 1, day));

  while (out.length < count) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      out.push(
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
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return out;
}

/** e.g. "EDT" — so a time offered in an email says which zone it is in. */
export function timeZoneAbbreviation(date: Date, timeZone: string): string {
  return (
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "short",
    })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value ?? timeZone
  );
}
