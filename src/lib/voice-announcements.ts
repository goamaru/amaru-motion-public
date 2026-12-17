/**
 * Pure logic for proactive meeting voice announcements.
 *
 * `computeDueAnnouncements` answers one question deterministically: given the
 * day's events, the current time, and what has already been spoken, which
 * announcements should fire right now? Keeping it pure makes the timing rules
 * unit-testable without a browser, a clock, or the TTS server.
 *
 * The client polls this on an interval and speaks whatever it returns, then
 * records each returned `key` so it never repeats a boundary.
 */

export interface AnnouncementEvent {
  id: string;
  title: string;
  /** ISO start; null for all-day events (which are never announced). */
  startIso: string | null;
  /** ISO end; null for all-day events. */
  endIso: string | null;
  /** Internal Hold blocks are placeholder time, not meetings — never announced. */
  isHold?: boolean;
}

export interface DueAnnouncement {
  /** Stable per-boundary id (`<eventId>:<boundary>`); the caller dedupes on this. */
  key: string;
  text: string;
}

/** Minutes before start to announce: 5 minutes out, then at start (0). */
export const START_LEAD_MINUTES = [5, 0] as const;
/** Minutes before end to announce: 5 minutes left, then 1 minute left. */
export const END_LEAD_MINUTES = [5, 1] as const;

/**
 * A boundary fires when `now` lands in [boundary, boundary + WINDOW). Wider than
 * the poll interval so a boundary can't slip between two polls, but small enough
 * that reopening the tab well after a boundary doesn't replay a stale alert.
 */
export const ANNOUNCEMENT_WINDOW_MS = 90_000;

const MINUTE_MS = 60_000;

interface Options {
  /** Injectable so tests are timezone-independent; prod uses the viewer's local clock. */
  formatClock?: (iso: string) => string;
}

function defaultFormatClock(iso: string): string {
  const label = new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  // "2:00 PM" reads better spoken as "2 PM"; keep "2:30 PM".
  return label.replace(":00", "");
}

function minutesWord(n: number): string {
  return n === 1 ? "minute" : "minutes";
}

function startText(event: AnnouncementEvent, lead: number, clock: string): string {
  if (lead === 0) return `Your ${clock}, ${event.title}, is starting.`;
  return `Your ${clock}, ${event.title}, starts in ${lead} ${minutesWord(lead)}.`;
}

function endText(event: AnnouncementEvent, lead: number): string {
  return `${event.title} ends in ${lead} ${minutesWord(lead)}.`;
}

export function computeDueAnnouncements(
  events: AnnouncementEvent[],
  now: Date,
  alreadyFired: ReadonlySet<string>,
  options: Options = {}
): DueAnnouncement[] {
  const formatClock = options.formatClock ?? defaultFormatClock;
  const nowMs = now.getTime();
  const due: DueAnnouncement[] = [];

  const inWindow = (boundaryMs: number): boolean =>
    nowMs >= boundaryMs && nowMs < boundaryMs + ANNOUNCEMENT_WINDOW_MS;

  for (const event of events) {
    if (event.isHold) continue;
    if (!event.startIso || !event.endIso) continue; // timed real meetings only

    const startMs = new Date(event.startIso).getTime();
    const endMs = new Date(event.endIso).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) continue;

    for (const lead of START_LEAD_MINUTES) {
      const key = `${event.id}:start-${lead}`;
      if (alreadyFired.has(key)) continue;
      if (inWindow(startMs - lead * MINUTE_MS)) {
        due.push({ key, text: startText(event, lead, formatClock(event.startIso)) });
      }
    }

    for (const lead of END_LEAD_MINUTES) {
      const key = `${event.id}:end-${lead}`;
      if (alreadyFired.has(key)) continue;
      // Only once the meeting is under way and before it actually ends — so a
      // very short meeting never warns "ends in 5 minutes" before it has begun.
      if (nowMs >= startMs && nowMs < endMs && inWindow(endMs - lead * MINUTE_MS)) {
        due.push({ key, text: endText(event, lead) });
      }
    }
  }

  return due;
}
