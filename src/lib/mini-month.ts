/**
 * Pure month-grid arithmetic for the mini calendar. Local dates only: the
 * picker lives in the browser and the user's browser zone is the zone they
 * read the calendar in. No I/O, no React.
 */

export interface MiniMonthDay {
  date: Date;
  /** Belongs to the anchored month (vs. leading/trailing overflow). */
  inMonth: boolean;
  /** "YYYY-MM-DD" in local time — the key the day endpoint takes. */
  key: string;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** "YYYY-MM-DD" for a local Date, the shape `/api/calendar/day` accepts. */
export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight for a "YYYY-MM-DD" key; null when malformed. */
export function dateFromKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key ?? "");
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

/** The first of the month `delta` months away (handles year rollover). */
export function shiftMonth(anchor: Date, delta: number): Date {
  return new Date(anchor.getFullYear(), anchor.getMonth() + delta, 1);
}

/**
 * Six rows of seven days, Sunday-first, always 42 cells so the grid never
 * changes height between months (a jumping grid is the kind of small thing
 * that makes a picker feel cheap).
 */
export function buildMiniMonthGrid(anchor: Date): MiniMonthDay[][] {
  const first = startOfMonth(anchor);
  const gridStart = new Date(first);
  gridStart.setDate(first.getDate() - first.getDay());

  const rows: MiniMonthDay[][] = [];
  for (let row = 0; row < 6; row += 1) {
    const cells: MiniMonthDay[] = [];
    for (let col = 0; col < 7; col += 1) {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + row * 7 + col);
      cells.push({
        date,
        inMonth: date.getMonth() === first.getMonth(),
        key: dateKey(date),
      });
    }
    rows.push(cells);
  }
  return rows;
}

/** e.g. "September 2026" */
export function formatMonthTitle(anchor: Date): string {
  return anchor.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
