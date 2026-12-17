import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import {
  CalendarCleanupError,
  deleteCalendarEvents,
} from "@/lib/calendar-cleanup";
import { calendarEventIdsForProposedTime } from "@/lib/hold-manager";
import {
  confirmHoldSlotAsMeeting,
  HoldConfirmError,
  type ConfirmHoldResult,
} from "@/lib/hold-confirm";
import type { Hold } from "@/lib/types";
import { requireActingUserId } from "@/lib/acting-user";
import { ensureHoldOwnership } from "@/lib/hold-ownership";
import { errorForLog } from "@/lib/log-error";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/holds/:id — Get a single hold.
 */
export async function GET(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    await ensureHoldOwnership();
    const userId = await requireActingUserId();
    const hold = await query<Hold>(
      `SELECT * FROM holds WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );

    if (!hold.length) {
      return NextResponse.json({ error: "Hold not found" }, { status: 404 });
    }

    return NextResponse.json(hold[0]);
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * PATCH /api/holds/:id — Update hold status (confirm, expire, decline).
 * Body: { status: "confirmed" | "expired" | "declined", confirmed_time?: string }
 *
 * On confirm: keeps the confirmed slot's calendar event, deletes the others.
 * On expire/decline: deletes all calendar hold events.
 */
export async function PATCH(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    await ensureHoldOwnership();
    const userId = await requireActingUserId();
    const body = await req.json();
    const { status, confirmed_time } = body;

    const validStatuses = ["confirmed", "expired", "declined"];
    if (!validStatuses.includes(status)) {
      return NextResponse.json(
        { error: `status must be one of: ${validStatuses.join(", ")}` },
        { status: 400 }
      );
    }

    // Get the existing hold
    const [existing] = await query<Hold>(
      `SELECT * FROM holds WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );
    if (!existing) {
      return NextResponse.json({ error: "Hold not found" }, { status: 404 });
    }
    if (existing.status !== "pending") {
      return NextResponse.json(
        { error: `Cannot transition from '${existing.status}' to '${status}'` },
        { status: 409 }
      );
    }

    let remainingProposedTimes = existing.proposed_times;
    let remainingEventIds = existing.google_event_ids;
    let savedConfirmedTime: string | null = null;
    let confirmation: ConfirmHoldResult | null = null;

    // Handle calendar event cleanup
    if (status === "confirmed") {
      const confirmedTimestamp = Date.parse(confirmed_time ?? "");
      const confirmedSlot = existing.proposed_times.find(
        (slot) => Date.parse(slot.start) === confirmedTimestamp
      );
      if (!Number.isFinite(confirmedTimestamp) || !confirmedSlot) {
        return NextResponse.json(
          { error: "confirmed_time must match one of the proposed times" },
          { status: 400 }
        );
      }

      // Keep the chosen option's whole event set. For an in-person option,
      // that is travel before + meeting protection + travel after.
      remainingProposedTimes = [confirmedSlot];
      remainingEventIds = calendarEventIdsForProposedTime(confirmedSlot);
      const keepIds = new Set(remainingEventIds);
      savedConfirmedTime = confirmedSlot.start;
      // The hold becomes the meeting: prospect invited, link attached. Only
      // then are the alternatives released, so a failure here leaves every
      // option still reserved.
      confirmation = await confirmHoldSlotAsMeeting(existing, confirmedSlot);
      await deleteCalendarEvents(
        existing.google_event_ids.filter((eventId) => !keepIds.has(eventId))
      );
    } else {
      // Expire or decline: delete all hold events
      await deleteCalendarEvents(existing.google_event_ids);
      remainingEventIds = [];
    }

    const [updated] = await query<Hold>(
      `UPDATE holds
       SET status = $1, confirmed_time = $2, proposed_times = $4,
           google_event_ids = $5, updated_at = NOW()
       WHERE id = $3 AND user_id = $6
       RETURNING *`,
      [
        status,
        savedConfirmedTime,
        id,
        JSON.stringify(remainingProposedTimes),
        remainingEventIds,
        userId,
      ]
    );

    return NextResponse.json(
      confirmation ? { ...updated, confirmation } : updated
    );
  } catch (error) {
    if (error instanceof CalendarCleanupError || error instanceof HoldConfirmError) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[holds] PATCH error:", errorForLog(error));
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * DELETE /api/holds/:id — Delete a hold and its calendar events.
 */
export async function DELETE(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    await ensureHoldOwnership();
    const userId = await requireActingUserId();

    const [hold] = await query<Hold>(
      `SELECT * FROM holds WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );
    if (!hold) {
      return NextResponse.json({ error: "Hold not found" }, { status: 404 });
    }

    // Do not remove the ledger row unless Calendar confirms that its tracked
    // artifacts are gone (or were already missing).
    await deleteCalendarEvents(hold.google_event_ids);

    await query(`DELETE FROM holds WHERE id = $1 AND user_id = $2`, [id, userId]);

    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (error instanceof CalendarCleanupError) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[holds] DELETE error:", errorForLog(error));
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
