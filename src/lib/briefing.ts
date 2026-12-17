import { todayWithCounts } from "./crm/store/today";
import type { calendar_v3 } from "googleapis";
import { listEvents } from "./google-calendar";
import { listInboxMessages } from "./google-gmail";
import { query } from "./db";
import { formatLocalTime, getSchedulingTimeZone } from "./calendar-busy";
import { zonedDateParts, zonedDay } from "./time-zones";
import { getEffectivePriority, sortTasksByUrgency } from "./task-priority";
import type { Task } from "./types";
import { createTtlCache, getCachedValue } from "./runtime-cache";
import { requireActingUserId } from "./acting-user";
import { ensureHoldOwnership } from "./hold-ownership";
import { dayInNewYork } from "./crm/dates";
import { selectHomeFollowUps, type DueReason } from "./crm/obligations";
import type { TodayRow } from "./crm/types";
import { isHoldTitle } from "./briefing-meetings";
import { errorForLog } from "./log-error";

const BRIEFING_TTL_MS = 15_000;
const briefingCaches = new Map<string,ReturnType<typeof createTtlCache<BriefingData>>>();

/** What Home reads of an open task. Two reads share it: the most pressing, and every one due soon. */
const OPEN_TASKS = `SELECT id, title, priority, deadline, estimated_minutes, scheduled_start, status, created_at
       FROM tasks
       WHERE status IN ('pending', 'scheduled', 'in_progress', 'waiting')`;

/** What the briefing reads. `failed` names the ones it could not, so an empty section isn't mistaken for an empty day. */
export type BriefingSource = "calendar" | "email" | "tasks" | "holds" | "crm";

/** A CRM follow-up cut down to what Home draws; the rest of the Today row stays in the CRM. */
export interface HomeFollowUp {
  id: string;
  title: string;
  reason: string;
  due_on: string | null;
  bucket: "your_move" | "follow_up" | "needs_review";
  kind: "conversation" | "meeting";
  /** Why it is due, and the New York day it came due. */
  dueReason: DueReason;
  cameDueOn: string;
  /** Their latest message's New York day; your latest reach-out's. Null when there is none. */
  wroteOn: string | null;
  youWroteOn: string | null;
  summary: string | null;
  /** The Gmail thread Email can open; null when the conversation isn't an email one. */
  threadId: string | null;
  /**
   * The conversation's newest message, and your latest reach-out when nothing has come back since, as moments: what a
   * reply written on Home reads the conversation by, as Today's does. Null when there is none; missing from servers
   * before Home could reply.
   */
  lastMessageAt?: string | null;
  repliedAt?: string | null;
  people: Array<{ id: string; name: string }>;
  /**
   * What the card's buttons read, as Today's card reads them off its row (D37): how the conversation reached him
   * (null for a meeting recap), whether Motion has yet to sort it, its deal, and the reminder a reply sent now would
   * get. Missing from servers before Home had the CRM's buttons.
   */
  channel?: string | null;
  notSorted?: boolean;
  dealId?: string | null;
  reminderIfReplied?: string | null;
}

export interface BriefingData {
  followUps?: {
    counts: Record<string, number>;
    /** Every current item, in Home's order. */
    items: HomeFollowUp[];
    /** Replies and follow-ups older than the current window. They stay in the CRM. */
    older: number;
  };
  greeting: string;
  date: string;
  /** The user's scheduling zone, and today's "YYYY-MM-DD" in it. */
  timeZone: string;
  todayKey: string;
  /** Sources that could not be read, in the order they load. */
  failed: BriefingSource[];
  calendar: {
    total: number;
    events: Array<{
      id: string;
      time: string;
      title: string;
      isHold?: boolean;
      /** Raw ISO start/end for client-side timing (null for all-day events). */
      startIso: string | null;
      endIso: string | null;
      /** The other guests by name: not the user, not rooms. */
      attendees: string[];
      /** The user declined it. It stays listed, so the screen can set it apart. */
      declined: boolean;
    }>;
  };
  emails: {
    unread: number;
    items: Array<{
      id: string;
      from: string;
      subject: string;
      snippet: string;
    }>;
  };
  tasks: {
    total: number;
    unscheduledCount: number;
    items: Array<{
      id: string;
      title: string;
      priority: number;
      deadline: string | null;
      estimatedMinutes: number | null;
      status: string;
    }>;
  };
  holds: {
    pending: number;
    items: Array<{
      id: string;
      prospectName: string;
      expiresAt: string | null;
      status: string;
    }>;
  };
}

/**
 * Calendar events need a stable identity the UI can key rows on. Google supplies
 * one — listEvents passes singleEvents: true, so a recurring series arrives
 * pre-expanded into instances that each carry their own id — but the API type
 * leaves `id` optional, and a repeat would silently collide as a React key and
 * render ghost rows. Uniqueness is enforced here rather than assumed.
 */
function uniqueCalendarEventId(
  rawId: string | null | undefined,
  index: number,
  seen: Set<string>
): string {
  let id = rawId || `missing-id-${index}`;

  if (!rawId) {
    console.warn(`[briefing] Calendar event ${index} has no id; keyed as "${id}"`);
  } else if (seen.has(id)) {
    console.warn(
      `[briefing] Duplicate calendar event id "${id}" at index ${index}; disambiguating`
    );
  }

  while (seen.has(id)) id = `${id}-${index}`;
  seen.add(id);
  return id;
}

function getGreeting(now: Date, timeZone: string): string {
  const { hour } = zonedDateParts(now, timeZone);
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/**
 * An all-day event is a date, not an instant, so "is it today" is a date
 * comparison (Google's end date is exclusive). The instant window alone can't
 * settle it: Google places all-day events in the calendar's own zone, so a
 * window that disagrees with that zone pulls in yesterday's all-day "Home"
 * working-location marker as a second row.
 */
function isOnDay(event: calendar_v3.Schema$Event, dayKey: string): boolean {
  const startDate = event.start?.date;
  if (!startDate) return true;
  const endDate = event.end?.date;
  return endDate ? startDate <= dayKey && dayKey < endDate : startDate === dayKey;
}

/**
 * A guest as the user knows them: their name, else what comes before the @ in
 * their address. The user and rooms aren't guests, and a guest Google gave
 * neither a name nor an address for has nothing to show.
 */
function attendeeName(guest: calendar_v3.Schema$EventAttendee): string[] {
  if (guest.self || guest.resource) return [];
  const name = guest.displayName || guest.email?.split("@")[0];
  return name ? [name] : [];
}

/** A row `selectHomeFollowUps` picked. It came due, so it has a reason and a day; only conversations and meetings come due. */
type HomeRow = TodayRow &
  Pick<HomeFollowUp, "kind" | "bucket"> & { due_reason: DueReason; came_due_on: string };

/**
 * A timestamp as Today's answer writes it, so Home and Today read a conversation by the same moment. Null when it is
 * missing or unreadable, so one bad value can't take Home's follow-ups down.
 */
function moment(value: string | Date | null | undefined): string | null {
  const at = value ? new Date(value) : null;
  return at && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
}

/**
 * Today rows carry far more than Home draws (state, context, drafts), so each
 * piece is copied across rather than the row, and `people` down to an id and a
 * name: what ships stays what the type declares.
 */
function toHomeFollowUp(row: HomeRow): HomeFollowUp {
  return {
    id: row.id,
    title: row.title,
    reason: row.reason,
    due_on: row.due_on,
    bucket: row.bucket,
    kind: row.kind,
    dueReason: row.due_reason,
    cameDueOn: row.came_due_on,
    // Postgres hands the timestamps over as Dates, so they are read as moments, never sliced as text.
    wroteOn: row.last_inbound_at ? dayInNewYork(row.last_inbound_at) : null,
    youWroteOn: row.replied_at ? dayInNewYork(row.replied_at) : null,
    summary: row.context?.summary ?? null,
    // Only an email conversation's external id is a Gmail thread Email can open.
    threadId: row.channel === "email" ? (row.external_id ?? null) : null,
    lastMessageAt: moment(row.last_message_at),
    repliedAt: moment(row.replied_at),
    people: (row.people ?? []).map(({ id, name }) => ({ id, name })),
    channel: row.channel ?? null,
    notSorted: row.not_sorted === true,
    dealId: row.deal_id ?? null,
    reminderIfReplied: row.reminder_if_replied ?? null,
  };
}

async function buildBriefingDataFresh(): Promise<BriefingData> {
  const now = new Date();
  // Everything below is the user's day, not the server's. This runs on Vercel
  // in UTC, where server-local formatting showed Eastern meetings 4-5 hours late.
  const timeZone = await getSchedulingTimeZone();
  const today = zonedDay(now, timeZone);

  const briefing: BriefingData = {
    greeting: getGreeting(now, timeZone),
    date: now.toLocaleDateString("en-US", {
      timeZone,
      weekday: "long",
      month: "long",
      day: "numeric",
    }),
    timeZone,
    todayKey: today.key,
    failed: [],
    calendar: { total: 0, events: [] },
    emails: { unread: 0, items: [] },
    tasks: { total: 0, unscheduledCount: 0, items: [] },
    holds: { pending: 0, items: [] },
  };

  try {
    const rawEvents = await listEvents(today.start, today.end);
    const events = rawEvents.filter(
      (event) => event.status !== "cancelled" && isOnDay(event, today.key)
    );
    briefing.calendar.total = events.length;
    const seenEventIds = new Set<string>();
    briefing.calendar.events = events.map((event, index) => {
      const start = event.start?.dateTime
        ? formatLocalTime(new Date(event.start.dateTime), timeZone)
        : "All day";

      const title = event.summary ?? "(No title)";
      const guests = event.attendees ?? [];
      return {
        id: uniqueCalendarEventId(event.id, index, seenEventIds),
        time: start,
        title,
        isHold: isHoldTitle(title),
        startIso: event.start?.dateTime ?? null,
        endIso: event.end?.dateTime ?? null,
        attendees: guests.flatMap(attendeeName),
        declined: guests.some((guest) => guest.self && guest.responseStatus === "declined"),
      };
    });
  } catch (error) {
    console.warn("[briefing] Calendar error:", errorForLog(error));
    briefing.failed.push("calendar");
  }

  try {
    const messages = await listInboxMessages(10, "primary");
    const unread = messages.filter((message) => !message.isRead);
    briefing.emails.unread = unread.length;
    briefing.emails.items = unread.slice(0, 5).map((message) => {
      const match = message.from.match(/^"?([^"<]+)"?\s*</);
      const from = match ? match[1].trim() : message.from.split("@")[0];
      return {
        id: message.id,
        from,
        subject: message.subject,
        snippet: message.snippet,
      };
    });
  } catch (error) {
    console.warn("[briefing] Email error:", errorForLog(error));
    briefing.failed.push("email");
  }

  try {
    // The 40 most pressing, plus every task whose deadline is past or within two days: a low-priority task due today can
    // sit outside the 40. The extra day leaves the client, which reads each deadline in the user's zone, to decide what is due today.
    const [pressing, due] = await Promise.all([
      query<Task>(`${OPEN_TASKS}
       ORDER BY priority ASC, deadline ASC NULLS LAST
       LIMIT 40`),
      query<Task>(`${OPEN_TASKS}
       AND deadline IS NOT NULL AND deadline < now() + interval '2 days'`),
    ]);
    const listed = new Set(pressing.map((task) => task.id));
    const prioritizedTasks = sortTasksByUrgency([...pressing, ...due.filter((task) => !listed.has(task.id))]);

    briefing.tasks.total = prioritizedTasks.length;
    briefing.tasks.unscheduledCount = prioritizedTasks.filter(
      (task) => !task.scheduled_start
    ).length;
    briefing.tasks.items = prioritizedTasks.map((task) => ({
      id: task.id,
      title: task.title,
      priority: getEffectivePriority(task),
      deadline: task.deadline,
      estimatedMinutes: task.estimated_minutes ?? null,
      status: task.status,
    }));
  } catch (error) {
    console.warn("[briefing] Tasks error:", error);
    briefing.failed.push("tasks");
  }

  try {
    await ensureHoldOwnership();
    const userId = await requireActingUserId();
    const holds = await query<{
      id: string;
      prospect_name: string;
      expires_at: string | null;
      status: string;
    }>(
      `SELECT id, prospect_name, expires_at, status
       FROM holds
       WHERE status = 'pending' AND user_id = $1
       ORDER BY expires_at ASC NULLS LAST`,
      [userId]
    );

    briefing.holds.pending = holds.length;
    briefing.holds.items = holds.map((hold) => ({
      id: hold.id,
      prospectName: hold.prospect_name,
      expiresAt: hold.expires_at,
      status: hold.status,
    }));
  } catch (error) {
    // The holds table may not exist in every environment.
    console.warn("[briefing] Holds error:", error);
    briefing.failed.push("holds");
  }

  try {
    // One Today computation gives both the rows and the counts.
    const { rows, counts } = await todayWithCounts(now);
    const { current, older } = selectHomeFollowUps(rows, dayInNewYork(now));
    briefing.followUps = {
      counts,
      // Every current row, uncut. Capping what Home draws is the list's job.
      items: (current as HomeRow[]).map(toHomeFollowUp),
      older,
    };
  } catch (error) {
    // Keep the rest of the day available if CRM is unavailable.
    console.warn("[briefing] CRM error:", error);
    briefing.failed.push("crm");
  }
  return briefing;
}

/**
 * The day's briefing, kept for 15 seconds per person so a burst of reads costs the sources one request. `fresh` skips
 * the copy: Home asks that way after it changed something, when the copy may still show what it was before.
 */
export async function buildBriefingData(options: { fresh?: boolean } = {}): Promise<BriefingData> {
  const userId = await requireActingUserId();
  let cache = options.fresh ? undefined : briefingCaches.get(userId);
  if (!cache) {
    // Only someone not held yet can push the oldest copy out; a fresh read from someone held just replaces theirs.
    if (!briefingCaches.has(userId) && briefingCaches.size >= 100) briefingCaches.delete(briefingCaches.keys().next().value!);
    // A new entry, not the old one emptied: a load still running on the old entry finishes into it, and can't overwrite this one.
    cache = createTtlCache<BriefingData>();
    briefingCaches.set(userId, cache);
  }
  // One with a source down isn't kept: Home's Try again has to ask the sources again, not get the same failure back.
  return getCachedValue(cache, BRIEFING_TTL_MS, buildBriefingDataFresh, (briefing) => briefing.failed.length === 0);
}
