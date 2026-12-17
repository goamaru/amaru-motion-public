import { checkTheirTimes, type TheirTimeCheck } from "@/lib/draft-writer/their-times";
import type { ReadingNeed, ReplyReading } from "@/lib/draft-writer/read-pass";
import { nextBusinessDays, suggestCalendarHolds, type HoldSuggestion } from "@/lib/hold-suggestions";
import { mealStartTimes } from "@/lib/meal-times";
import {
  defaultMeetingType,
  defaultMeetingTypeProfiles,
  selectMeetingTypeByKeywords,
  type MeetingTypeProfile,
} from "@/lib/meeting-types";
import { timeZoneAbbreviation, zonedDateParts } from "@/lib/time-zones";
import type { Hold, MeetingMode } from "@/lib/types";

export interface OfferedOption { ref: "T1" | "T2" | "T3"; start: string; end: string }

export interface TimesPlan {
  profile: MeetingTypeProfile;
  meetingMode: MeetingMode;
  /** The type's link, else the default link; "" when neither is set. */
  bookingLink: string;
  theirTimes: TheirTimeCheck[];
  /** None, 2 or 3. */
  options: OfferedOption[];
  linkOnly: boolean;
  notice?: string;
}

export const NEEDS_TIMES: ReadonlySet<ReadingNeed> = new Set<ReadingNeed>([
  "offer_times", "answer_their_time", "move_meeting",
]);

const REFS = ["T1", "T2", "T3"] as const;
const MIN_OPTIONS = 2;
const MAX_SEARCH_DAYS = 62;
const FAR_OUT_DAYS = 92;
const COUNTER_LEAD_MS = 2 * 60 * 60_000;
const COUNTER_SPAN_DAYS = 14;
const OFFER_SPAN_DAYS = 6;
const MORE_WEEKS_DAYS = 14;
const DAY_START = 9 * 60;
const DAY_END = 17 * 60;

const FEW_TIMES_NOTICE = "Your calendar has fewer than 2 open times in reach, so the draft offers your calendar link instead.";
const FAR_OUT_NOTICE = "They asked about dates more than three months out, so the draft offers your calendar link instead.";
const NO_LINK_NOTICE = "Motion couldn't find 2 open times to offer and this meeting type has no calendar link, so the draft offers no times.";

const pad2 = (n: number) => String(n).padStart(2, "0");

function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

function ymdInZone(date: Date, timeZone: string): string {
  const { year, month, day } = zonedDateParts(date, timeZone);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

const toMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const toClock = (minutes: number) => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;

/** "Wednesday, Dec 16 at 10:00 AM EST" in his zone. */
export function formatSlotLabel(startIso: string, timeZone: string): string {
  const date = new Date(startIso);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  }).formatToParts(date);
  const get = (type: string) => (parts.find((part) => part.type === type)?.value ?? "").replace(/[  ]/g, " ");
  return `${get("weekday")}, ${get("month")} ${get("day")} at ${get("hour")}:${get("minute")} ${get("dayPeriod")} ${timeZoneAbbreviation(date, timeZone)}`;
}

function pickProfile(input: { reading: ReplyReading; profiles: MeetingTypeProfile[]; defaultBookingLink: string; conversationText: string }): MeetingTypeProfile {
  const { reading, profiles } = input;
  return (
    profiles.find((p) => p.enabled && p.id === reading.meetingTypeId) ??
    selectMeetingTypeByKeywords(input.conversationText, profiles) ??
    defaultMeetingType(profiles) ??
    defaultMeetingTypeProfiles(input.defaultBookingLink)[0]
  );
}

/** Their time and the nearby half hours that fit inside 9 to 5, nearest first. */
function nearbyStartTimes(time: string, durationMinutes: number): string[] {
  const at = toMinutes(time);
  const offsets = [0, 30, -30, 60, -60, 90, -90, 120, -120];
  const times = offsets
    .map((offset) => at + offset)
    .filter((start) => start >= DAY_START && start + durationMinutes <= DAY_END)
    .map(toClock);
  return [...new Set(times)];
}

/** Motion, not the model, picks the times a reply offers. */
export async function planTimes(input: {
  reading: ReplyReading;
  profiles: MeetingTypeProfile[];
  defaultBookingLink: string;
  conversationText: string;
  timeZone: string;
  now: Date;
  heldForThem: Hold[];
}): Promise<TimesPlan> {
  const { reading, timeZone, now } = input;
  const profile = pickProfile(input);
  const meetingMode: MeetingMode = reading.inPerson || reading.meal ? "in_person" : profile.meetingMode;
  const bookingLink = profile.bookingLink || input.defaultBookingLink || "";
  const plan: TimesPlan = { profile, meetingMode, bookingLink, theirTimes: [], options: [], linkOnly: false };
  if (!NEEDS_TIMES.has(reading.needs)) return plan;

  const { window, meal } = reading;
  // Weekend days are never offered; the reading keeps what they wrote.
  const weekdays = window.weekdays.filter((day) => day >= 1 && day <= 5);
  const duration = profile.durationMinutes;

  if (reading.needs === "answer_their_time") {
    plan.theirTimes = await checkTheirTimes({
      proposed: reading.proposed, durationMinutes: duration, meetingMode, meal, timeZone, now, heldForThem: input.heldForThem,
    });
    if (plan.theirTimes.some((check) => check.status === "free" || check.status === "held_for_them")) return plan;
  }

  const today = ymdInZone(now, timeZone);
  const giveUp = (notice: string): TimesPlan => {
    if (!bookingLink) return { ...plan, notice: NO_LINK_NOTICE };
    return { ...plan, linkOnly: true, notice };
  };
  if (window.from && daysBetween(today, window.from) > FAR_OUT_DAYS) return giveUp(FAR_OUT_NOTICE);

  const search = async (extra: {
    dateFrom?: string; dateTo?: string; anchor: Date; minLeadBusinessDays?: number; businessDays?: number; startTimes?: string[];
  }): Promise<HoldSuggestion[]> => {
    const { dateFrom, dateTo } = extra;
    const capped = dateFrom && dateTo && daysBetween(dateFrom, dateTo) > MAX_SEARCH_DAYS ? addDays(dateFrom, MAX_SEARCH_DAYS) : dateTo;
    return suggestCalendarHolds({
      ...extra,
      dateTo: capped,
      count: 3,
      distinctDaysOnly: true,
      durationMinutes: duration,
      meetingMode,
      timeZone,
      ...(weekdays.length > 0 ? { weekdays } : {}),
      ...(!meal && window.timeFrom ? { timeFrom: window.timeFrom } : {}),
      ...(!meal && window.timeTo ? { timeTo: window.timeTo } : {}),
    });
  };

  let found: HoldSuggestion[];
  if (reading.needs === "answer_their_time") {
    const anchor = new Date(now.getTime() + COUNTER_LEAD_MS);
    const dateFrom = reading.proposed[0]?.date ?? (window.from as string);
    const dateTo = addDays(dateFrom, COUNTER_SPAN_DAYS);
    const theirTime = reading.proposed.find((entry) => entry.time)?.time ?? null;
    let startTimes: string[] | undefined;
    if (meal) {
      const usual = mealStartTimes(meal, duration, { timeFrom: window.timeFrom, timeTo: window.timeTo });
      const at = theirTime ? toMinutes(theirTime) : null;
      startTimes = at === null ? usual : [...usual].sort((a, b) => Math.abs(toMinutes(a) - at) - Math.abs(toMinutes(b) - at));
    } else if (theirTime) {
      const nearby = nearbyStartTimes(theirTime, duration);
      startTimes = nearby.length > 0 ? nearby : undefined;
    }
    found = await search({ anchor, dateFrom, dateTo, startTimes });
    if (found.length < MIN_OPTIONS && startTimes && !meal) found = await search({ anchor, dateFrom, dateTo });
  } else {
    const startTimes = meal ? mealStartTimes(meal, duration, { timeFrom: window.timeFrom, timeTo: window.timeTo }) : undefined;
    const thirdDay = ymdInZone(nextBusinessDays(now, 1, timeZone, 2)[0], timeZone);
    let dateFrom: string | undefined;
    let dateTo: string;
    if (window.from || window.to) {
      dateFrom = window.from && window.from > thirdDay ? window.from : thirdDay;
      dateTo = window.to ?? addDays(dateFrom, OFFER_SPAN_DAYS);
      if (dateTo < dateFrom) dateTo = addDays(dateFrom, OFFER_SPAN_DAYS);
      found = await search({ anchor: now, dateFrom, dateTo, startTimes });
    } else {
      dateFrom = thirdDay;
      dateTo = ymdInZone(nextBusinessDays(now, 5, timeZone, 2).at(-1) as Date, timeZone);
      found = await search({ anchor: now, minLeadBusinessDays: 3, businessDays: 5, startTimes });
    }
    if (found.length < MIN_OPTIONS) {
      found = await search({ anchor: now, dateFrom, dateTo: addDays(dateTo, MORE_WEEKS_DAYS), startTimes });
    }
  }

  if (found.length < MIN_OPTIONS) return giveUp(FEW_TIMES_NOTICE);
  plan.options = [...found]
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, REFS.length)
    .map((slot, index) => ({ ref: REFS[index], start: slot.start, end: slot.end }));
  return plan;
}
