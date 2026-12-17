const DATE_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function dateToInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function toDateInputValue(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return dateToInputValue(value);
  return value.slice(0, 10);
}

export function isValidDateInput(value: string | null | undefined): value is string {
  if (!value) return false;

  const match = DATE_INPUT_PATTERN.exec(value.slice(0, 10));
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const candidate = new Date(year, month - 1, day);

  return (
    candidate.getFullYear() === year &&
    candidate.getMonth() === month - 1 &&
    candidate.getDate() === day
  );
}

export function parseDateInput(value: string): Date {
  const dateValue = toDateInputValue(value);
  if (!isValidDateInput(dateValue)) {
    throw new Error(`Invalid date: ${value}`);
  }

  const [year, month, day] = dateValue.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function compareDateInputs(left: string, right: string): number {
  return parseDateInput(left).getTime() - parseDateInput(right).getTime();
}

export function formatDateLabel(
  value: string,
  options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }
): string {
  return parseDateInput(value).toLocaleDateString("en-US", options);
}

export function dateInputTimestamp(value: string): number {
  return parseDateInput(value).getTime();
}

export function daysFromToday(value: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((parseDateInput(value).getTime() - today.getTime()) / DAY_MS);
}

/**
 * Relative deadline label for a task row: "today", "+3d", "-2d".
 *
 * Parses the date-only portion as a *local* date. `new Date("2026-07-20")`
 * parses as UTC midnight, which in any negative UTC offset lands on the
 * nineteenth — a task due today would read "-1d".
 *
 * `now` is injectable so callers (and tests) aren't at the mercy of the clock.
 */
export function formatDueLabel(
  value: string | null | undefined,
  now: Date = new Date()
): string {
  const dateValue = toDateInputValue(value);
  if (!isValidDateInput(dateValue)) return "";

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((parseDateInput(dateValue).getTime() - todayStart.getTime()) / DAY_MS);

  if (diffDays === 0) return "today";
  return diffDays > 0 ? `+${diffDays}d` : `${diffDays}d`;
}

/**
 * When a task was completed, for the "past tasks" list: "today", "yesterday",
 * "3d ago", then a calendar date once it's a week old ("37d ago" is noise; a
 * date is what you actually scan for).
 *
 * Unlike a deadline this is a full timestamp, so it's parsed as an instant and
 * then compared by local calendar day.
 */
export function formatCompletedLabel(
  value: string | null | undefined,
  now: Date = new Date()
): string {
  if (!value) return "";

  const completed = new Date(value);
  if (Number.isNaN(completed.getTime())) return "";

  const completedDay = new Date(completed.getFullYear(), completed.getMonth(), completed.getDate());
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((todayStart.getTime() - completedDay.getTime()) / DAY_MS);

  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return completedDay.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function validateOptionalDate(
  value: string | null | undefined,
  label: string
): string | null {
  if (value == null || value === "") return null;
  return isValidDateInput(value) ? null : `${label} must be a valid date`;
}

export function validateOrderedDates(
  start: string | Date | null | undefined,
  end: string | Date | null | undefined,
  message: string
): string | null {
  if (!start || !end) return null;

  // PostgreSQL TIMESTAMPTZ values arrive from node-postgres as Date objects.
  // Normalize both persisted values and request strings before validation so a
  // status-only task update cannot crash while checking unchanged plan dates.
  const startValue = toDateInputValue(start);
  const endValue = toDateInputValue(end);

  if (!isValidDateInput(startValue) || !isValidDateInput(endValue)) return null;
  return compareDateInputs(endValue, startValue) > 0 ? null : message;
}
