import { AsyncLocalStorage } from "node:async_hooks";
import type { calendar_v3 } from "googleapis";
import type { Hold, ProposedTime } from "@/lib/types";
import type { WriterEffort } from "@/lib/draft-writer/writer-settings";

/**
 * A replay reruns a draft "as of" the day its email arrived: the calendar and
 * the clock read as they were then, and no real hold is ever made. Like
 * acting-user.ts, it rides the async context, so everything the draft calls
 * inherits it. This file has type imports only, so the calendar and hold code
 * can import it without loading settings.
 */
export interface ReplayReport {
  usage?: { inputTokens: number; outputTokens: number };
  timings?: { readMs: number; findMs: number; writeMs: number; totalMs: number };
  usedSlots?: ProposedTime[];
  needs?: string;
}

export interface ReplayOptions {
  asOf: Date;
  writer?: "old" | "new";
  effort?: WriterEffort;
  /** Made-up cases: used instead of Google. */
  calendar?: calendar_v3.Schema$Event[];
  /** Made-up cases: Motion's holds as of then. */
  holds?: Hold[];
  /** The new writer fills it for the comparison page. */
  report?: ReplayReport;
  /** When the comparison case started, in ms: the new writer's time counts from it (M3). */
  startedAt?: number;
}

const replayStore = new AsyncLocalStorage<ReplayOptions>();

export function runReplay<T>(options: ReplayOptions, work: () => Promise<T>): Promise<T> {
  return replayStore.run(options, work);
}

export function replayContext(): ReplayOptions | undefined {
  return replayStore.getStore();
}

/** The replay date inside a replay (a copy, callers may mutate it), else now. */
export function currentTime(): Date {
  const replay = replayStore.getStore();
  return replay ? new Date(replay.asOf.getTime()) : new Date();
}

/** Drop events created after `asOf`; events with no `created` are kept. */
export function eventsKnownAt(
  events: calendar_v3.Schema$Event[],
  asOf: Date
): calendar_v3.Schema$Event[] {
  return events.filter((event) => {
    if (!event.created) return true;
    const created = Date.parse(event.created);
    return Number.isNaN(created) || created <= asOf.getTime();
  });
}

function eventBounds(event: calendar_v3.Schema$Event): { start: number; end: number } | null {
  const start = event.start?.dateTime ?? (event.start?.date ? `${event.start.date}T00:00:00Z` : null);
  const end = event.end?.dateTime ?? (event.end?.date ? `${event.end.date}T00:00:00Z` : null);
  if (!start || !end) return null;
  const s = Date.parse(start);
  const e = Date.parse(end);
  return Number.isNaN(s) || Number.isNaN(e) ? null : { start: s, end: e };
}

/** Events of a made-up calendar that overlap [timeMin, timeMax). */
export function eventsOverlapping(
  events: calendar_v3.Schema$Event[],
  timeMin: Date,
  timeMax: Date
): calendar_v3.Schema$Event[] {
  return events.filter((event) => {
    const bounds = eventBounds(event);
    return !!bounds && bounds.start < timeMax.getTime() && bounds.end > timeMin.getTime();
  });
}
