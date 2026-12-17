/**
 * US holidays people schedule around ("after Thanksgiving", "after the
 * holidays"), as local calendar dates. The meeting planner is told the dates
 * rather than trusted to work out which Thursday Thanksgiving falls on.
 */
export interface UpcomingHoliday {
  name: string;
  /** YYYY-MM-DD */
  date: string;
  /** The first working day after it: not a weekend, not a holiday or the
   * weekday it is observed on, and not the Friday after Thanksgiving. */
  nextWorkday: string;
}

const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));
const dayKey = (day: Date) => day.toISOString().slice(0, 10);

/** The nth weekday (Sunday = 0) of a month; n = -1 is the last. */
function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  if (n < 0) {
    const last = utc(year, month + 1, 0);
    return utc(year, month, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
  }
  const first = utc(year, month, 1).getUTCDay();
  return utc(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
}

function holidaysIn(year: number): Array<{ name: string; date: Date }> {
  return [
    { name: "New Year's Day", date: utc(year, 1, 1) },
    { name: "Martin Luther King Jr. Day", date: nthWeekday(year, 1, 1, 3) },
    { name: "Presidents' Day", date: nthWeekday(year, 2, 1, 3) },
    { name: "Memorial Day", date: nthWeekday(year, 5, 1, -1) },
    { name: "Juneteenth", date: utc(year, 6, 19) },
    { name: "Independence Day", date: utc(year, 7, 4) },
    { name: "Labor Day", date: nthWeekday(year, 9, 1, 1) },
    { name: "Thanksgiving", date: nthWeekday(year, 11, 4, 4) },
    { name: "Christmas Day", date: utc(year, 12, 25) },
  ];
}

/** A Saturday holiday is observed on the Friday before it, a Sunday one on the Monday after. */
function daysOff(year: number): string[] {
  return holidaysIn(year).flatMap(({ name, date }) => {
    const shift = (days: number) => dayKey(new Date(date.getTime() + days * 86_400_000));
    const weekday = date.getUTCDay();
    return [
      dayKey(date),
      ...(weekday === 6 ? [shift(-1)] : weekday === 0 ? [shift(1)] : []),
      ...(name === "Thanksgiving" ? [shift(1)] : []),
    ];
  });
}

/**
 * Whether a local date (YYYY-MM-DD) is one of these holidays, the weekday one
 * is observed on, or the Friday after Thanksgiving: no day to offer a meeting.
 */
export function isUsDayOff(day: string): boolean {
  const year = Number(day.slice(0, 4));
  // A Saturday New Year's Day is observed on December 31 of the year before.
  return daysOff(year).includes(day) || daysOff(year + 1).includes(day);
}

/** The holidays from `today` (YYYY-MM-DD) through the year ahead, in order. */
export function upcomingUsHolidays(today: string): UpcomingHoliday[] {
  const start = new Date(`${today}T00:00:00Z`);
  const end = new Date(start.getTime() + 365 * 86_400_000);
  const year = start.getUTCFullYear();
  const off = new Set([year - 1, year, year + 1, year + 2].flatMap(daysOff));
  return [year, year + 1]
    .flatMap(holidaysIn)
    .filter(({ date }) => date >= start && date < end)
    .map(({ name, date }) => {
      const next = new Date(date);
      do next.setUTCDate(next.getUTCDate() + 1);
      while (next.getUTCDay() === 0 || next.getUTCDay() === 6 || off.has(dayKey(next)));
      return { name, date: dayKey(date), nextWorkday: dayKey(next) };
    });
}
