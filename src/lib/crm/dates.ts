export const CRM_ZONE = "America/New_York";
// Built once: making a formatter costs ~25µs, and one Today load asks for
// thousands of days.
const NEW_YORK_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: CRM_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function dayInNewYork(value: Date | string = new Date()): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return NEW_YORK_DAY.format(date);
}
const NEW_YORK_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: CRM_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h12",
});
/** The time of day in New York as h:mm, like "9:05" or "10:42": no am or pm. */
export function timeInNewYork(value: Date | string = new Date()): string {
  const date = typeof value === "string" ? new Date(value) : value;
  // The parts, not the formatted text, so no am/pm marker or odd space comes along.
  const parts = NEW_YORK_CLOCK.formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("hour")}:${part("minute")}`;
}
export function isDay(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function addDays(day: string, count: number): string {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}
export function businessDays(day: string, count: number): string {
  let result = day;
  for (let n = 0; n < count; ) {
    result = addDays(result, 1);
    const weekday = new Date(result + "T12:00:00Z").getUTCDay();
    if (weekday !== 0 && weekday !== 6) n++;
  }
  return result;
}
export function nextBusinessDay(day: string): string {
  return businessDays(day, 1);
}
