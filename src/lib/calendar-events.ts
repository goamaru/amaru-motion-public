import { calendar_v3 } from "googleapis";
import type { CalendarEvent, MeetingProvider } from "./types";

export const MOTION_EVENT_PRIVATE_KEYS = {
  meetingProvider: "amaru_meeting_provider",
  zoomMeetingId: "amaru_zoom_meeting_id",
  zoomJoinUrl: "amaru_zoom_join_url",
  zoomStartUrl: "amaru_zoom_start_url",
  /** The Gmail message and conversation an event was added from (Email → Add to calendar). */
  emailMessageId: "amaru_email_message_id",
  emailThreadId: "amaru_email_thread_id",
} as const;

function getPrivateValue(
  event: calendar_v3.Schema$Event,
  key: string
): string | undefined {
  return event.extendedProperties?.private?.[key] ?? undefined;
}

export function getStoredMeetingProvider(
  event: calendar_v3.Schema$Event
): MeetingProvider {
  const stored = getPrivateValue(event, MOTION_EVENT_PRIVATE_KEYS.meetingProvider);

  if (stored === "zoom" || stored === "google-meet" || stored === "none") {
    return stored;
  }

  if (getPrivateValue(event, MOTION_EVENT_PRIVATE_KEYS.zoomJoinUrl)) {
    return "zoom";
  }

  if (event.hangoutLink) {
    return "google-meet";
  }

  // A Zoom link someone else made (an invite's, or an email's added with Add
  // to calendar) reads as Zoom too; only a stored meeting ID makes it Motion's.
  const location = event.location?.toLowerCase() ?? "";
  if (location.includes("zoom.us/")) {
    return "zoom";
  }

  return "none";
}

export function getMotionPrivateProps(
  event: calendar_v3.Schema$Event
): Record<string, string> {
  return { ...(event.extendedProperties?.private ?? {}) };
}

export function buildMotionPrivateProps(
  existingPrivate: Record<string, string> | undefined,
  options: {
    meetingProvider?: MeetingProvider;
    zoomMeetingId?: string | null;
    zoomJoinUrl?: string | null;
    zoomStartUrl?: string | null;
  }
): Record<string, string> | undefined {
  const next = { ...(existingPrivate ?? {}) };

  delete next[MOTION_EVENT_PRIVATE_KEYS.meetingProvider];
  delete next[MOTION_EVENT_PRIVATE_KEYS.zoomMeetingId];
  delete next[MOTION_EVENT_PRIVATE_KEYS.zoomJoinUrl];
  delete next[MOTION_EVENT_PRIVATE_KEYS.zoomStartUrl];

  if (options.meetingProvider && options.meetingProvider !== "none") {
    next[MOTION_EVENT_PRIVATE_KEYS.meetingProvider] = options.meetingProvider;
  }
  if (options.zoomMeetingId) {
    next[MOTION_EVENT_PRIVATE_KEYS.zoomMeetingId] = options.zoomMeetingId;
  }
  if (options.zoomJoinUrl) {
    next[MOTION_EVENT_PRIVATE_KEYS.zoomJoinUrl] = options.zoomJoinUrl;
  }
  if (options.zoomStartUrl) {
    next[MOTION_EVENT_PRIVATE_KEYS.zoomStartUrl] = options.zoomStartUrl;
  }

  return Object.keys(next).length > 0 ? next : undefined;
}

export function getZoomMeetingId(
  event: calendar_v3.Schema$Event
): string | undefined {
  return getPrivateValue(event, MOTION_EVENT_PRIVATE_KEYS.zoomMeetingId);
}

export function mapGoogleCalendarEvent(
  event: calendar_v3.Schema$Event,
  fallbackId = ""
): CalendarEvent {
  const meetingProvider = getStoredMeetingProvider(event);
  const zoomJoinUrl = getPrivateValue(event, MOTION_EVENT_PRIVATE_KEYS.zoomJoinUrl);

  return {
    id: event.id ?? fallbackId,
    summary: event.summary ?? "(No title)",
    description: event.description ?? undefined,
    start: event.start?.dateTime ?? event.start?.date ?? "",
    end: event.end?.dateTime ?? event.end?.date ?? "",
    isAllDay: !event.start?.dateTime,
    location: event.location ?? undefined,
    hangoutLink: event.hangoutLink ?? undefined,
    conferenceLink: zoomJoinUrl ?? event.hangoutLink ?? undefined,
    attendees: (event.attendees ?? [])
      .map((attendee) => attendee.email)
      .filter(Boolean) as string[],
    htmlLink: event.htmlLink ?? undefined,
    status: event.status ?? undefined,
    colorId: event.colorId ?? undefined,
    recurrence: event.recurrence?.filter(Boolean) ?? undefined,
    timeZone: event.start?.timeZone ?? event.end?.timeZone ?? undefined,
    meetingProvider,
    zoomManaged: Boolean(getZoomMeetingId(event)),
  };
}
