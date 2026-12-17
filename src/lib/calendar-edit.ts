import { getEvent, updateEvent, deleteEvent } from "@/lib/google-calendar";
import { getZoomMeetingId } from "@/lib/calendar-events";
import { updateZoomMeeting, deleteZoomMeeting } from "@/lib/zoom";
import { formatLocalTime, getSchedulingTimeZone } from "@/lib/calendar-busy";

/**
 * Editing an existing calendar event, with the app's real side effects.
 *
 * `updateEvent`/`deleteEvent` in google-calendar.ts touch Google and nothing
 * else. But this app also provisions Zoom meetings for events (see the PATCH
 * and DELETE handlers in `src/app/api/calendar/events/[id]/route.ts`). Editing
 * through the raw functions would move an event while leaving its Zoom meeting
 * at the old time, or delete an event and orphan the meeting behind it.
 *
 * Everything that edits an event from the assistant goes through here.
 */

/** Rescheduling an all-day event through the timed path would silently convert it. */
export class AllDayEditError extends Error {
  constructor(summary: string) {
    super(
      `"${summary}" is an all-day event and cannot be rescheduled to specific times. ` +
        `Change it in Google Calendar directly.`
    );
    this.name = "AllDayEditError";
  }
}

export interface RescheduleResult {
  id: string;
  summary: string;
  start: string;
  end: string;
  startLocal: string;
  endLocal: string;
  timeZone: string;
  zoomSynced: boolean;
  htmlLink?: string | null;
}

export async function rescheduleCalendarEvent(
  eventId: string,
  opts: { start: string; end: string; timeZone?: string }
): Promise<RescheduleResult> {
  const existing = await getEvent(eventId);
  const summary = existing.summary ?? "(no title)";

  if (!existing.start?.dateTime) {
    throw new AllDayEditError(summary);
  }

  const timeZone =
    opts.timeZone ?? existing.start.timeZone ?? (await getSchedulingTimeZone());
  const zoomMeetingId = getZoomMeetingId(existing);

  // Zoom first, deliberately. If it fails we have changed nothing; if we moved
  // Google first and Zoom then failed, the invite and the link would disagree
  // and nothing would say so.
  if (zoomMeetingId) {
    await updateZoomMeeting(zoomMeetingId, {
      topic: summary,
      agenda: existing.description || undefined,
      start: opts.start,
      end: opts.end,
      timeZone,
    });
  }

  const updated = await updateEvent(eventId, {
    start: opts.start,
    end: opts.end,
    timeZone,
  });

  return {
    id: eventId,
    summary,
    start: opts.start,
    end: opts.end,
    startLocal: formatLocalTime(new Date(opts.start), timeZone),
    endLocal: formatLocalTime(new Date(opts.end), timeZone),
    timeZone,
    zoomSynced: Boolean(zoomMeetingId),
    htmlLink: updated?.htmlLink ?? null,
  };
}

export interface RemoveResult {
  id: string;
  summary: string;
  hadZoom: boolean;
}

export async function removeCalendarEvent(eventId: string): Promise<RemoveResult> {
  const existing = await getEvent(eventId);
  const summary = existing.summary ?? "(no title)";
  const zoomMeetingId = getZoomMeetingId(existing);

  // Same ordering rule: kill the Zoom meeting first. A deleted calendar event
  // with a live Zoom meeting behind it is invisible and unrecoverable.
  if (zoomMeetingId) {
    await deleteZoomMeeting(zoomMeetingId);
  }
  await deleteEvent(eventId);

  return { id: eventId, summary, hadZoom: Boolean(zoomMeetingId) };
}

export interface DetailsResult {
  id: string;
  summary: string;
  zoomSynced: boolean;
}

export async function updateCalendarEventDetails(
  eventId: string,
  fields: { summary?: string; description?: string; location?: string }
): Promise<DetailsResult> {
  const existing = await getEvent(eventId);
  const nextSummary = fields.summary ?? existing.summary ?? "(no title)";
  const nextDescription = fields.description ?? existing.description ?? undefined;
  const zoomMeetingId = getZoomMeetingId(existing);

  // A renamed meeting whose Zoom topic still says the old thing is confusing
  // for everyone who joins it.
  if (zoomMeetingId && (fields.summary !== undefined || fields.description !== undefined)) {
    if (!existing.start?.dateTime || !existing.end?.dateTime) {
      throw new AllDayEditError(nextSummary);
    }
    await updateZoomMeeting(zoomMeetingId, {
      topic: nextSummary,
      agenda: nextDescription || undefined,
      start: existing.start.dateTime,
      end: existing.end.dateTime,
      timeZone: existing.start.timeZone ?? (await getSchedulingTimeZone()),
    });
  }

  await updateEvent(eventId, {
    start: existing.start?.dateTime ?? existing.start?.date ?? "",
    end: existing.end?.dateTime ?? existing.end?.date ?? "",
    isAllDay: !existing.start?.dateTime,
    timeZone: existing.start?.timeZone ?? undefined,
    summary: nextSummary,
    description: fields.description,
    location: fields.location,
  });

  return { id: eventId, summary: nextSummary, zoomSynced: Boolean(zoomMeetingId) };
}
