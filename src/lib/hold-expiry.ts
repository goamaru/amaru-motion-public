import { query } from "@/lib/db";
import {
  CalendarCleanupError,
  deleteCalendarEvents,
} from "@/lib/calendar-cleanup";
import { calendarEventIdsForProposedTime } from "@/lib/hold-manager";
import type { Hold, ProposedTime } from "@/lib/types";
import { requireActingUserId } from "@/lib/acting-user";
import { ensureHoldOwnership } from "@/lib/hold-ownership";

/**
 * The missing half of the holds state machine.
 *
 * Holds are created as opaque tentative events, and `toBusyIntervals` counts
 * them as busy — deliberately, that is what reserving a slot means. But
 * nothing ever released them: every prospect who went silent kept eating
 * calendar time forever (nine hours per in-person hold), and the slot search
 * routed around ghosts until "no open days" was the normal answer. This
 * sweeper releases each slot as it passes, per slot rather than per hold, so
 * a Tue/Wed/Thu offer sheds Tuesday on Tuesday night and stays live for the
 * rest.
 */

/** A slot is over when its meeting — and any travel protection — has passed. */
function slotEndMs(slot: ProposedTime): number {
  const candidates = [
    Date.parse(slot.end),
    slot.protected_end ? Date.parse(slot.protected_end) : Number.NaN,
  ].filter(Number.isFinite);
  // A malformed slot is never auto-released; deleting calendar events on a
  // timestamp we cannot read is how a real meeting gets swept by accident.
  return candidates.length > 0
    ? Math.max(...candidates)
    : Number.POSITIVE_INFINITY;
}

export interface HoldExpirySweepResult {
  scanned: number;
  slotsReleased: number;
  holdsExpired: number;
  /** Hold ids whose Calendar cleanup failed; their rows are untouched and the next run retries. */
  failures: string[];
}

export async function releaseElapsedHoldSlots(
  options: { now?: Date } = {}
): Promise<HoldExpirySweepResult> {
  await ensureHoldOwnership();
  const userId = await requireActingUserId();
  const nowMs = (options.now ?? new Date()).getTime();
  const holds = await query<Hold>(
    `SELECT * FROM holds WHERE status = 'pending' AND user_id = $1`,
    [userId]
  );

  const result: HoldExpirySweepResult = {
    scanned: holds.length,
    slotsReleased: 0,
    holdsExpired: 0,
    failures: [],
  };

  for (const hold of holds) {
    const elapsed = hold.proposed_times.filter(
      (slot) => slotEndMs(slot) <= nowMs
    );
    if (elapsed.length === 0) continue;
    const live = hold.proposed_times.filter((slot) => slotEndMs(slot) > nowMs);

    const releasedIds = new Set(
      elapsed.flatMap(calendarEventIdsForProposedTime)
    );

    try {
      await deleteCalendarEvents([...releasedIds]);
    } catch (error) {
      // The row stays untouched so the next hourly run retries the cleanup.
      if (error instanceof CalendarCleanupError) {
        console.error(
          `[hold-expiry] Could not release events for hold ${hold.id}:`,
          error.message
        );
        result.failures.push(hold.id);
        continue;
      }
      throw error;
    }

    // Subtract rather than recompute: an id the slots do not account for
    // stays tracked instead of being silently orphaned on the calendar.
    const remainingIds = hold.google_event_ids.filter(
      (eventId) => !releasedIds.has(eventId)
    );
    const status = live.length > 0 ? "pending" : "expired";
    const nextExpiresAt =
      live.length > 0
        ? new Date(Math.max(...live.map(slotEndMs))).toISOString()
        : null;

    await query(
      `UPDATE holds
          SET proposed_times = $2,
              google_event_ids = $3,
              status = $4,
              expires_at = COALESCE($5, expires_at),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $6`,
      [hold.id, JSON.stringify(live), remainingIds, status, nextExpiresAt, userId]
    );

    result.slotsReleased += elapsed.length;
    if (status === "expired") result.holdsExpired += 1;
  }

  return result;
}
