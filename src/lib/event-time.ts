import { zonedDateParts } from "@/lib/time-zones";

/**
 * Resolves model-supplied date strings into calendar-ready values.
 *
 * Models do not reliably emit ISO 8601 even when the tool schema demands it —
 * observed output includes "tomorrow at 9:00 AM". Passing that to `new Date()`
 * yields Invalid Date, and `.toISOString()` on it throws RangeError, which
 * surfaced to the model as the useless "Invalid time value".
 *
 * Everything here is CIVIL arithmetic — year/month/day and hour/minute — never
 * instants. Google resolves the wall time itself from {dateTime, timeZone}, so
 * we never convert to UTC and are therefore DST-immune by construction rather
 * than by careful handling.
 */

export type TimeCertainty = "exact" | "ambiguous";

export interface ResolvedTime {
  /** Local wall time, no offset: "2026-07-22T09:00:00". Pair with timeZone. */
  dateTime: string;
  timeZone: string;
  certainty: TimeCertainty;
  /** Exactly what the model sent, so the confirm card can show it. */
  sourceText: string;
}

export interface ResolvedDate {
  /** "2026-07-22" */
  date: string;
  certainty: TimeCertainty;
  sourceText: string;
}

export class TimeParseError extends Error {
  readonly field: string;
  readonly input: string;

  constructor(field: string, input: string, now: Date, timeZone: string) {
    const today = civilToday(now, timeZone);
    const example = `${pad4(today.year)}-${pad2(today.month)}-${pad2(today.day)}T09:00:00`;
    super(
      `${field} could not be parsed: ${JSON.stringify(input)}. ` +
        `Today is ${pad4(today.year)}-${pad2(today.month)}-${pad2(today.day)} (${timeZone}). ` +
        `Use ISO 8601, e.g. ${example}.`
    );
    this.name = "TimeParseError";
    this.field = field;
    this.input = input;
  }
}

interface Civil {
  year: number;
  month: number;
  day: number;
}

interface Clock {
  hour: number;
  minute: number;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const pad4 = (n: number) => String(n).padStart(4, "0");

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/**
 * The civil date "now" falls on, in the target zone.
 *
 * Delegates to `zonedDateParts` rather than re-deriving it — this file used to
 * carry its own Intl-based copy of the same logic.
 */
function civilToday(now: Date, timeZone: string): Civil {
  const { year, month, day } = zonedDateParts(now, timeZone);
  return { year, month, day };
}

/** Day of week (0=Sunday) for a civil date. */
function civilWeekday(c: Civil): number {
  return new Date(Date.UTC(c.year, c.month - 1, c.day)).getUTCDay();
}

/**
 * Add days to a civil date. Uses UTC internally purely as calendar arithmetic —
 * no zone is involved and no DST transition can perturb it.
 */
function addDays(c: Civil, days: number): Civil {
  const d = new Date(Date.UTC(c.year, c.month - 1, c.day));
  d.setUTCDate(d.getUTCDate() + days);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

const fmtDate = (c: Civil) => `${pad4(c.year)}-${pad2(c.month)}-${pad2(c.day)}`;
const fmtTime = (t: Clock) => `${pad2(t.hour)}:${pad2(t.minute)}:00`;

/**
 * Full ISO datetime, matched as a unit.
 *
 * This MUST be checked before the generic date/clock extractors. In
 * "2026-07-22T09:00:00" there is no word boundary before "09" (both "T" and "0"
 * are word characters), so a `\b\d{1,2}:\d{2}\b` clock regex skips it and
 * matches the SECONDS pair "00:00" instead — silently booking 9am events at
 * midnight.
 */
const ISO_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** Pull a time of day out of the text, if present. Returns null when absent. */
function extractClock(text: string): Clock | null {
  const m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (m) {
    let hour = Number(m[1]);
    const minute = Number(m[2] ?? "0");
    const isPm = /^p/i.test(m[3]);
    if (hour === 12) hour = isPm ? 12 : 0;
    else if (isPm) hour += 12;
    if (hour > 23 || minute > 59) return null;
    return { hour, minute };
  }
  // 24-hour "14:30". Requires the colon so a bare "9/24" is not read as a time.
  const m24 = text.match(/\b(\d{1,2}):(\d{2})\b/);
  if (m24) {
    const hour = Number(m24[1]);
    const minute = Number(m24[2]);
    if (hour > 23 || minute > 59) return null;
    return { hour, minute };
  }
  return null;
}

interface CivilResult {
  civil: Civil;
  certainty: TimeCertainty;
}

/** Resolve the DATE portion only. Returns null if no date could be found. */
function extractCivil(text: string, today: Civil): CivilResult | null {
  const lower = text.toLowerCase();

  // ISO or slash-free explicit date: 2026-07-24
  const iso = lower.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    return {
      civil: { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) },
      certainty: "exact",
    };
  }

  if (/\btoday\b|\btonight\b/.test(lower)) return { civil: today, certainty: "exact" };
  if (/\btomorrow\b/.test(lower)) return { civil: addDays(today, 1), certainty: "exact" };
  if (/\byesterday\b/.test(lower)) return { civil: addDays(today, -1), certainty: "exact" };

  // Month name: "July 24", "Jul 24 2026"
  const monthName = lower.match(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?\b/
  );
  if (monthName) {
    const month = MONTHS.findIndex((m) => m.startsWith(monthName[1])) + 1;
    return {
      civil: {
        year: monthName[3] ? Number(monthName[3]) : today.year,
        month,
        day: Number(monthName[2]),
      },
      certainty: "exact",
    };
  }

  // Slash date: "9/24" or "9/24/2026"
  const slash = lower.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) {
    const year = slash[3]
      ? Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3])
      : today.year;
    return {
      civil: { year, month: Number(slash[1]), day: Number(slash[2]) },
      certainty: "exact",
    };
  }

  // Weekday. Ambiguous by intent: "next Tuesday" means different things to
  // different people, so we resolve to the soonest FUTURE occurrence and make
  // the caller confirm rather than silently guessing.
  const weekday = lower.match(
    /\b(?:(next|this|coming)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/
  );
  if (weekday) {
    // Documented rule: ALWAYS the soonest future occurrence, and never today.
    // "next"/"this"/"coming" are deliberately treated identically — people
    // disagree about what they mean, so rather than encode one camp's reading we
    // resolve consistently and make the user confirm the actual date.
    const target = WEEKDAYS.indexOf(weekday[2]);
    const current = civilWeekday(today);
    let delta = (target - current + 7) % 7;
    if (delta === 0) delta = 7;
    return { civil: addDays(today, delta), certainty: "ambiguous" };
  }

  return null;
}

export function resolveEventTime(
  field: string,
  input: string,
  opts: { now: Date; timeZone: string }
): ResolvedTime {
  const text = (input ?? "").trim();
  if (!text) throw new TimeParseError(field, input ?? "", opts.now, opts.timeZone);

  // Fast path: a complete ISO datetime is taken as a unit. Must precede the
  // generic extractors — see the ISO_DATETIME comment for why.
  const iso = text.match(ISO_DATETIME);
  if (iso) {
    return {
      dateTime: `${iso[1]}-${iso[2]}-${iso[3]}T${iso[4]}:${iso[5]}:${iso[6] ?? "00"}`,
      timeZone: opts.timeZone,
      certainty: "exact",
      sourceText: text,
    };
  }

  const today = civilToday(opts.now, opts.timeZone);
  const datePart = extractCivil(text, today);
  const clock = extractClock(text);

  // A start/end time with no hour is underspecified — guessing an hour would put
  // a real event at a made-up time, so we make the model say which.
  if (!datePart || !clock) {
    throw new TimeParseError(field, text, opts.now, opts.timeZone);
  }

  return {
    dateTime: `${fmtDate(datePart.civil)}T${fmtTime(clock)}`,
    timeZone: opts.timeZone,
    certainty: datePart.certainty,
    sourceText: text,
  };
}

export function resolveEventDate(
  field: string,
  input: string,
  opts: { now: Date; timeZone: string }
): ResolvedDate {
  const text = (input ?? "").trim();
  if (!text) throw new TimeParseError(field, input ?? "", opts.now, opts.timeZone);

  const today = civilToday(opts.now, opts.timeZone);
  const datePart = extractCivil(text, today);
  if (!datePart) throw new TimeParseError(field, text, opts.now, opts.timeZone);

  return {
    date: fmtDate(datePart.civil),
    certainty: datePart.certainty,
    sourceText: text,
  };
}
