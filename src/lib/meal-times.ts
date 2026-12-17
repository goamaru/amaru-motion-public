/**
 * When people actually eat. A lunch request used to search 11:30–2:00 and
 * take the earliest open time, so the offer read 11:30 AM; breakfast and
 * dinner fell outside the 9-to-5 search and could not be offered at all.
 * A meal now offers only its usual start times, in this order of preference.
 */
export const MEALS = ["breakfast", "lunch", "dinner"] as const;
export type Meal = (typeof MEALS)[number];

export const MEAL_START_TIMES: Record<Meal, readonly string[]> = {
  breakfast: ["08:00", "08:30", "09:00"],
  lunch: ["12:00", "12:30", "13:00"],
  dinner: ["18:30", "19:00", "19:30"],
};

// "After lunch" and "pre-dinner" place a meeting around a meal, not at one.
const MEAL_WORD = /(?<!\b(?:after|before|post|pre)[- ]?)\b(breakfast|lunch|dinner)(?:es|s|time)?\b/gi;

export function isMeal(value: unknown): value is Meal {
  return MEALS.includes(value as Meal);
}

/** Whether `text` talks about meals at all, even "after lunch" or two of them. */
export function mentionsMeal(text: string): boolean {
  return /\b(?:breakfast|lunch|dinner)/i.test(text);
}

/** The one meal `text` names, or null when it names none or several. */
export function mealNamedIn(text: string): Meal | null {
  const named = new Set(
    [...text.matchAll(MEAL_WORD)].map((match) => match[1].toLowerCase())
  );
  const [only] = named;
  return named.size === 1 && isMeal(only) ? only : null;
}

const toMinutes = (clock: string) =>
  Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const toClock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * The start times to offer for a meal. Times the writer gave still hold: the
 * meal's usual times inside them, or each half hour from their start when
 * none of those fit ("lunch at 11:30"). Empty when the meal can't fit.
 */
export function mealStartTimes(
  meal: Meal,
  durationMinutes: number,
  bounds: { timeFrom?: string | null; timeTo?: string | null } = {}
): string[] {
  const { timeFrom, timeTo } = bounds;
  const earliest = timeFrom ? toMinutes(timeFrom) : 0;
  const latest = (timeTo ? toMinutes(timeTo) : 24 * 60) - durationMinutes;
  const usual = MEAL_START_TIMES[meal].filter(
    (time) => toMinutes(time) >= earliest && toMinutes(time) <= latest
  );
  if (usual.length || !timeFrom || !timeTo) return usual;
  const named: string[] = [];
  for (let at = earliest; at <= latest; at += 30) named.push(toClock(at));
  return named;
}

/** "12:00, 12:30, or 1:00 PM": each time, with AM or PM where it changes. */
export function formatStartTimes(times: readonly string[]): string {
  const labels = times.map((time, index) => {
    const minutes = toMinutes(time);
    const half = minutes < 12 * 60 ? "AM" : "PM";
    const next = times[index + 1];
    const nextHalf = next === undefined ? null : toMinutes(next) < 12 * 60 ? "AM" : "PM";
    const hour = Math.floor(minutes / 60) % 12 || 12;
    const clock = `${hour}:${String(minutes % 60).padStart(2, "0")}`;
    return half === nextHalf ? clock : `${clock} ${half}`;
  });
  if (labels.length < 3) return labels.join(" or ");
  return `${labels.slice(0, -1).join(", ")}, or ${labels.at(-1)}`;
}
