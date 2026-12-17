import { query } from "@/lib/db";
import { requireActingUserId } from "@/lib/acting-user";
import { ensureHoldOwnership } from "@/lib/hold-ownership";
import { ensureHoldDiscoveryColumns } from "@/lib/hold-discovery-schema";
import { createEvent, deleteEvent } from "@/lib/google-calendar";
import type {
  CreateHoldInput,
  Hold,
  MeetingMode,
  ProposedTime,
} from "@/lib/types";
import type { calendar_v3 } from "googleapis";
import { randomUUID } from "node:crypto";
import { replayContext } from "@/lib/draft-replay";

export class HoldValidationError extends Error {}

function validateProposedTimes(proposedTimes: ProposedTime[]): ProposedTime[] {
  if (proposedTimes.length === 0) {
    throw new HoldValidationError("At least one proposed time is required");
  }

  return proposedTimes.map((slot) => {
    const start = new Date(slot.start);
    const end = new Date(slot.end);
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end.getTime() <= start.getTime()
    ) {
      throw new HoldValidationError("Every hold slot needs a valid start and end time");
    }
    return { start: start.toISOString(), end: end.toISOString() };
  });
}

export function calendarEventIdsForProposedTime(slot: ProposedTime): string[] {
  if (slot.calendar_event_ids?.length) return slot.calendar_event_ids;
  return slot.google_event_id ? [slot.google_event_id] : [];
}

function inPersonWindow(slot: ProposedTime): {
  travelStart: string;
  meetingStart: string;
  visibleEnd: string;
  protectedMeetingEnd: string;
  travelEnd: string;
} {
  const meetingStartMs = Date.parse(slot.start);
  const visibleEndMs = Date.parse(slot.end);
  const visibleMinutes = (visibleEndMs - meetingStartMs) / (60 * 1000);
  if (![30, 45, 60].includes(visibleMinutes)) {
    throw new HoldValidationError(
      "In-person holds must offer a 30, 45, or 60 minute meeting"
    );
  }

  return {
    travelStart: new Date(meetingStartMs - 60 * 60 * 1000).toISOString(),
    meetingStart: new Date(meetingStartMs).toISOString(),
    visibleEnd: new Date(visibleEndMs).toISOString(),
    protectedMeetingEnd: new Date(meetingStartMs + 60 * 60 * 1000).toISOString(),
    travelEnd: new Date(meetingStartMs + 2 * 60 * 60 * 1000).toISOString(),
  };
}

/**
 * Create the Google Calendar events and the matching Holds ledger row as one
 * logical operation. Calendar events are rolled back if any event or the DB
 * insert fails, so the UI cannot report a hold that was never reserved.
 */
export async function createCalendarHold(input: CreateHoldInput, signal?: AbortSignal): Promise<Hold> {
  signal?.throwIfAborted();
  const replay = replayContext();
  function checkInput() {
    const prospectName = input.prospect_name?.trim();
    if (!prospectName) {
      throw new HoldValidationError("prospect_name is required");
    }
    const proposedTimes = validateProposedTimes(input.proposed_times ?? []);
    const meetingMode: MeetingMode = input.meeting_mode ?? "zoom";
    if (meetingMode !== "zoom" && meetingMode !== "in_person") {
      throw new HoldValidationError("meeting_mode must be zoom or in_person");
    }
    return { prospectName, proposedTimes, meetingMode };
  }
  const sourceThreadId = input.source_thread_id?.trim() || null;
  const sourceSubject = input.source_subject?.trim().slice(0, 300) || null;
  if (replay) {
    // A replay never holds anything: same checks as a real hold, then a dry run.
    const { prospectName, proposedTimes } = checkInput();
    const at = replay.asOf.toISOString();
    return {
      id: `dry-run-${randomUUID()}`,
      prospect_name: prospectName,
      prospect_email: input.prospect_email?.trim() || null,
      proposed_times: proposedTimes,
      status: "pending",
      confirmed_time: null,
      google_event_ids: [],
      outreach_channel: input.outreach_channel ?? null,
      message_draft: input.message_draft ?? null,
      expires_at: input.expires_at ?? null,
      created_at: at,
      updated_at: at,
      source_thread_id: sourceThreadId,
      source_subject: sourceSubject,
    };
  }
  // Both are catalog checks that run DDL only when a column is missing.
  await ensureHoldOwnership();
  await ensureHoldDiscoveryColumns();
  const userId = await requireActingUserId();
  const { prospectName, proposedTimes, meetingMode } = checkInput();
  const eventIds: string[] = [];
  const proposedTimesWithEvents: ProposedTime[] = [];

  const prospectDetails = [
    `Calendar hold for prospect: ${prospectName}`,
    input.prospect_email?.trim()
      ? `Email: ${input.prospect_email.trim()}`
      : "",
    input.message_draft?.trim()
      ? `Outreach: ${input.message_draft.trim().slice(0, 200)}`
      : "",
  ].filter(Boolean);

  try {
    async function createTrackedEvent(event: calendar_v3.Schema$Event): Promise<string> {
      signal?.throwIfAborted();
      const created = await createEvent(event);
      if (!created.id) {
        throw new Error("Google Calendar did not return an event ID");
      }
      eventIds.push(created.id);
      signal?.throwIfAborted();
      return created.id;
    }

    for (const slot of proposedTimes) {
      if (meetingMode === "in_person") {
        const window = inPersonWindow(slot);
        const description = [
          ...prospectDetails,
          `In-person option shown to recipient: ${window.meetingStart} to ${window.visibleEnd}`,
          "Calendar protection: 1 hour travel before, 1 hour meeting window, 1 hour travel after",
        ].join("\n");
        const slotEventIds: string[] = [];

        slotEventIds.push(
          await createTrackedEvent({
            summary: `🚗 TRAVEL TO: ${prospectName}`,
            description,
            start: { dateTime: window.travelStart },
            end: { dateTime: window.meetingStart },
            colorId: "6",
            status: "tentative",
            transparency: "opaque",
          })
        );
        const meetingEventId = await createTrackedEvent({
          summary: `⏳ IN PERSON HOLD: ${prospectName}`,
          description,
          start: { dateTime: window.meetingStart },
          end: { dateTime: window.protectedMeetingEnd },
          colorId: "5",
          status: "tentative",
          transparency: "opaque",
        });
        slotEventIds.push(meetingEventId);
        slotEventIds.push(
          await createTrackedEvent({
            summary: `🚗 TRAVEL FROM: ${prospectName}`,
            description,
            start: { dateTime: window.protectedMeetingEnd },
            end: { dateTime: window.travelEnd },
            colorId: "6",
            status: "tentative",
            transparency: "opaque",
          })
        );

        proposedTimesWithEvents.push({
          ...slot,
          google_event_id: meetingEventId,
          calendar_event_ids: slotEventIds,
          meeting_mode: meetingMode,
          protected_start: window.travelStart,
          protected_end: window.travelEnd,
        });
      } else {
        const eventId = await createTrackedEvent({
          summary: `⏳ HOLD: ${prospectName}`,
          description: prospectDetails.join("\n"),
          start: { dateTime: slot.start },
          end: { dateTime: slot.end },
          colorId: "5",
          status: "tentative",
          // A hold reserves the slot. "tentative" is an event status, not a
          // valid Google Calendar transparency value.
          transparency: "opaque",
        });
        proposedTimesWithEvents.push({
          ...slot,
          google_event_id: eventId,
          calendar_event_ids: [eventId],
          meeting_mode: meetingMode,
          protected_start: slot.start,
          protected_end: slot.end,
        });
      }
    }

    // The ledger's expiry label and the sweeper use the same boundary: the
    // final protected block. A fixed 48-hour timestamp could read "Expired"
    // while future options were still intentionally held on Calendar.
    const expiresAt =
      input.expires_at ??
      new Date(
        Math.max(
          ...proposedTimesWithEvents.map((slot) =>
            Date.parse(slot.protected_end ?? slot.end)
          )
        )
      ).toISOString();
    signal?.throwIfAborted();
    const [hold] = await query<Hold>(
      `INSERT INTO holds (
         user_id, prospect_name, prospect_email, proposed_times, google_event_ids,
         outreach_channel, message_draft, expires_at, source_thread_id, source_subject
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        userId,
        prospectName,
        input.prospect_email?.trim() || null,
        JSON.stringify(proposedTimesWithEvents),
        eventIds,
        input.outreach_channel || null,
        input.message_draft?.trim() || null,
        expiresAt,
        sourceThreadId,
        sourceSubject,
      ]
    );

    if (!hold) throw new Error("Hold could not be saved");
    if (signal?.aborted) {
      await query("UPDATE holds SET status = 'declined' WHERE id = $1 AND user_id = $2", [hold.id, userId]);
      signal.throwIfAborted();
    }
    return hold;
  } catch (error) {
    await Promise.allSettled(eventIds.map((eventId) => deleteEvent(eventId)));
    throw error;
  }
}

/**
 * Holds already offered to someone: those tied to this email thread or made
 * for this address, newest first. The one-writer drafts use it so a reply
 * never double-books or re-offers.
 */
export async function listHoldsForReply(match: { threadId?: string; email?: string }): Promise<Hold[]> {
  const threadId = match.threadId?.trim() || undefined;
  const email = match.email?.trim().toLowerCase() || undefined;
  if (!threadId && !email) return [];

  const replay = replayContext();
  if (replay?.holds) {
    return replay.holds
      .filter(
        (hold) =>
          hold.status === "pending" &&
          ((!!threadId && hold.source_thread_id === threadId) ||
            (!!email && hold.prospect_email?.trim().toLowerCase() === email))
      )
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 20);
  }

  if (!replay) await ensureHoldDiscoveryColumns();
  const userId = await requireActingUserId();
  const params: unknown[] = [userId];
  const matches: string[] = [];
  const placeholder = (value: unknown) => {
    params.push(value);
    return "$" + params.length;
  };
  if (threadId) matches.push(`source_thread_id = ${placeholder(threadId)}`);
  if (email) matches.push(`lower(prospect_email) = ${placeholder(email)}`);
  // In a replay those holds' status has moved on, so go by when they were made
  // and whether they were still pending then: a hold that changed after asOf was.
  const asOfParam = replay ? placeholder(replay.asOf.toISOString()) : "";
  const timeFilter = replay
    ? `created_at <= ${asOfParam} AND (status = 'pending' OR updated_at > ${asOfParam})`
    : "status = 'pending'";
  return query<Hold>(
    `SELECT * FROM holds
      WHERE user_id = $1 AND ${timeFilter} AND (${matches.join(" OR ")})
      ORDER BY created_at DESC
      LIMIT 20`,
    params
  );
}
