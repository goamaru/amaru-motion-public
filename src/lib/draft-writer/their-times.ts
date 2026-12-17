import { checkHoldAvailability, HoldAvailabilityChanged } from "@/lib/hold-availability";
import type { Meal } from "@/lib/meal-times";
import type { Hold, MeetingMode } from "@/lib/types";
import { isUsDayOff } from "@/lib/us-holidays";
import { zonedDateParts, zonedDateTimeToDate, zonedWeekday } from "@/lib/time-zones";

export type TheirTimeStatus = "free" | "busy" | "outside_usual_hours" | "held_for_them";

export interface TheirTimeCheck {
  ref: "P1" | "P2" | "P3";
  start: string;
  end: string;
  status: TheirTimeStatus;
  holdId?: string;
}

const REFS = ["P1", "P2", "P3"] as const;
const HELD_MATCH_MS = 60_000;
const DAY_START_MINUTES = 9 * 60;
const DAY_END_MINUTES = 17 * 60;
const MIN_LEAD_MS = 2 * 60 * 60_000;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Why a time falls outside his usual hours, or null when it fits. */
export function usualHoursProblem(
  slot: { start: Date; end: Date },
  options: { meal: Meal | null; timeZone: string; now: Date }
): "not_a_business_day" | "outside_hours" | "too_soon" | null {
  const { timeZone } = options;
  const start = zonedDateParts(slot.start, timeZone);
  const dayKey = `${start.year}-${pad2(start.month)}-${pad2(start.day)}`;
  const weekday = zonedWeekday(slot.start, timeZone);
  if (weekday === 0 || weekday === 6 || isUsDayOff(dayKey)) return "not_a_business_day";

  if (!options.meal) {
    const end = zonedDateParts(slot.end, timeZone);
    const startMinutes = start.hour * 60 + start.minute;
    const endMinutes = end.hour * 60 + end.minute;
    const endsNextDay = end.day !== start.day || end.month !== start.month || end.year !== start.year;
    if (startMinutes < DAY_START_MINUTES || endsNextDay || endMinutes > DAY_END_MINUTES) return "outside_hours";
  }

  if (slot.start.getTime() < options.now.getTime() + MIN_LEAD_MS) return "too_soon";
  return null;
}

function heldHoldId(heldForThem: Hold[], start: Date): string | null {
  for (const hold of heldForThem) {
    for (const slot of hold.proposed_times) {
      const slotStart = Date.parse(slot.start);
      if (Number.isFinite(slotStart) && Math.abs(slotStart - start.getTime()) <= HELD_MATCH_MS) return hold.id;
    }
  }
  return null;
}

/** Decide, for each time they proposed, whether it works. Motion decides, not the model. */
export async function checkTheirTimes(input: {
  proposed: Array<{ date: string; time: string | null }>;
  durationMinutes: number;
  meetingMode: MeetingMode;
  meal: Meal | null;
  timeZone: string;
  now: Date;
  heldForThem: Hold[];
}): Promise<TheirTimeCheck[]> {
  const checks: TheirTimeCheck[] = [];
  const timed = input.proposed.filter((entry) => entry.time).slice(0, REFS.length);
  for (const entry of timed) {
    const [year, month, day] = entry.date.split("-").map(Number);
    const [hour, minute] = (entry.time as string).split(":").map(Number);
    const start = zonedDateTimeToDate({ year, month, day, hour, minute }, input.timeZone);
    const end = new Date(start.getTime() + input.durationMinutes * 60_000);
    const check: TheirTimeCheck = {
      ref: REFS[checks.length],
      start: start.toISOString(),
      end: end.toISOString(),
      status: "free",
    };

    const holdId = heldHoldId(input.heldForThem, start);
    if (holdId) {
      check.status = "held_for_them";
      check.holdId = holdId;
    } else if (usualHoursProblem({ start, end }, { meal: input.meal, timeZone: input.timeZone, now: input.now })) {
      check.status = "outside_usual_hours";
    } else {
      try {
        await checkHoldAvailability({
          prospect_name: "their time",
          proposed_times: [{ start: check.start, end: check.end }],
          meeting_mode: input.meetingMode,
        });
      } catch (error) {
        if (!(error instanceof HoldAvailabilityChanged)) throw error;
        check.status = "busy";
      }
    }
    checks.push(check);
  }
  return checks;
}
