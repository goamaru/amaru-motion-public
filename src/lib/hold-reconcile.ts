import type { calendar_v3 } from "googleapis";
import { query } from "@/lib/db";
import { listEvents } from "@/lib/google-calendar";
import {
  CalendarCleanupError,
  deleteCalendarEvents,
} from "@/lib/calendar-cleanup";
import type { Hold, ProposedTime } from "@/lib/types";
import { requireActingUserId } from "@/lib/acting-user";
import { ensureHoldOwnership } from "@/lib/hold-ownership";

/**
 * Notice confirmations that happened outside Motion.
 *
 * A prospect who books through the booking link, or a meeting created by hand
 * after a "Thursday works" reply, produces a real event with the prospect as
 * an attendee — and left every ⏳ HOLD standing, because nothing told the
 * ledger. This finds that event and adopts it: the hold's own calendar
 * blocks are released and the ledger row now points at the real meeting.
 */

export interface ProspectMeetingMatch {
  event: calendar_v3.Schema$Event;
  /** The offered slot the meeting landed on, or null when it was booked at another time. */
  slot: ProposedTime | null;
}

function overlaps(event: calendar_v3.Schema$Event, slot: ProposedTime): boolean {
  const eventStart = Date.parse(event.start?.dateTime ?? "");
  const eventEnd = Date.parse(event.end?.dateTime ?? "");
  const slotStart = Date.parse(slot.start);
  const slotEnd = Date.parse(slot.end);
  return (
    Number.isFinite(eventStart) &&
    Number.isFinite(eventEnd) &&
    eventStart < slotEnd &&
    eventEnd > slotStart
  );
}

/**
 * The real meeting with this hold's prospect, if one exists among `events`.
 * The hold's own events never match, cancelled ones never match, and a
 * meeting on one of the offered slots is preferred over one elsewhere.
 */
export function findProspectMeeting(
  events: calendar_v3.Schema$Event[],
  hold: Pick<Hold, "prospect_email" | "google_event_ids" | "proposed_times">
): ProspectMeetingMatch | null {
  const email = hold.prospect_email?.trim().toLowerCase();
  if (!email) return null;

  const own = new Set<string>([
    ...hold.google_event_ids,
    ...hold.proposed_times.flatMap((slot) => [
      ...(slot.calendar_event_ids ?? []),
      ...(slot.google_event_id ? [slot.google_event_id] : []),
    ]),
  ]);

  const candidates = events.filter(
    (event) =>
      event.id &&
      !own.has(event.id) &&
      event.status !== "cancelled" &&
      event.start?.dateTime &&
      event.end?.dateTime &&
      (event.attendees ?? []).some(
        (attendee) => attendee.email?.trim().toLowerCase() === email
      )
  );
  if (candidates.length === 0) return null;

  for (const event of candidates) {
    const slot = hold.proposed_times.find((candidate) => overlaps(event, candidate));
    if (slot) return { event, slot };
  }
  return { event: candidates[0], slot: null };
}

export interface HoldReconcileResult {
  scanned: number;
  adopted: number;
  /** Hold ids whose Calendar cleanup failed; untouched, retried next run. */
  failures: string[];
}

/** How far past the last offered slot to look for an out-of-slot booking. */
const LOOKAHEAD_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function reconcileConfirmedHolds(
  options: { now?: Date } = {}
): Promise<HoldReconcileResult> {
  await ensureHoldOwnership();
  const userId = await requireActingUserId();
  const now = options.now ?? new Date();
  const holds = await query<Hold>(
    `SELECT * FROM holds
     WHERE status = 'pending' AND prospect_email IS NOT NULL AND user_id = $1`,
    [userId]
  );
  const result: HoldReconcileResult = { scanned: holds.length, adopted: 0, failures: [] };

  for (const hold of holds) {
    if (hold.proposed_times.length === 0) continue;

    const slotEnds = hold.proposed_times.map((slot) => Date.parse(slot.end)).filter(Number.isFinite);
    const rangeStart = new Date(now.getTime() - DAY_MS);
    const rangeEnd = new Date(
      Math.max(...slotEnds, now.getTime()) + LOOKAHEAD_DAYS * DAY_MS
    );

    const events = await listEvents(rangeStart, rangeEnd);
    const match = findProspectMeeting(events, hold);
    if (!match) continue;

    try {
      await deleteCalendarEvents(hold.google_event_ids);
    } catch (error) {
      if (error instanceof CalendarCleanupError) {
        console.error(
          `[hold-reconcile] Could not release holds for ${hold.id}:`,
          error.message
        );
        result.failures.push(hold.id);
        continue;
      }
      throw error;
    }

    const eventId = match.event.id ?? "";
    const adopted: ProposedTime = {
      start: match.event.start?.dateTime ?? match.slot?.start ?? "",
      end: match.event.end?.dateTime ?? match.slot?.end ?? "",
      google_event_id: eventId,
      // Deliberately not in `calendar_event_ids` or the row's tracked ids:
      // the real meeting is the user's, and a "discard" on this ledger row
      // must never delete it.
      calendar_event_ids: [],
      meeting_mode: match.slot?.meeting_mode ?? hold.proposed_times[0]?.meeting_mode,
    };

    await query(
      `UPDATE holds
          SET status = 'confirmed',
              confirmed_time = $2,
              proposed_times = $3,
              google_event_ids = $4,
              updated_at = NOW()
        WHERE id = $1 AND user_id = $5`,
      [hold.id, adopted.start, JSON.stringify([adopted]), [], userId]
    );
    result.adopted += 1;
  }

  return result;
}
