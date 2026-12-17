import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  buildMotionPrivateProps,
  getMotionPrivateProps,
  getStoredMeetingProvider,
  getZoomMeetingId,
  mapGoogleCalendarEvent,
} from "@/lib/calendar-events";
import {
  deleteEvent,
  getEvent,
  respondToEventInvitation,
  updateEvent,
  type CalendarInviteResponseStatus,
} from "@/lib/google-calendar";
import type { MeetingProvider } from "@/lib/types";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import {
  ZoomConfigurationError,
  createZoomMeeting,
  deleteZoomMeeting,
  updateZoomMeeting,
} from "@/lib/zoom";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const { id } = await params;
    const event = await getEvent(id);
    return NextResponse.json(mapGoogleCalendarEvent(event, id));
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to fetch calendar event";
    console.error("[calendar/events/:id] GET error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  let createdZoomMeetingId: string | null = null;
  try {
    const { id } = await params;
    const body = (await req.json()) as {
      start?: string;
      end?: string;
      isAllDay?: boolean;
      timeZone?: string;
      summary?: string;
      description?: string | null;
      location?: string | null;
      attendees?: string[];
      recurrence?: string[];
      addGoogleMeet?: boolean;
      meetingProvider?: MeetingProvider;
      responseStatus?: CalendarInviteResponseStatus;
      calendarId?: string;
    };

    if (body.responseStatus) {
      if (!["accepted", "tentative", "declined"].includes(body.responseStatus)) {
        return NextResponse.json(
          { error: "Invalid RSVP status" },
          { status: 400 }
        );
      }

      const updated = await respondToEventInvitation(
        id,
        body.responseStatus,
        body.calendarId?.trim() || "primary"
      );

      return NextResponse.json(mapGoogleCalendarEvent(updated, id));
    }

    const existing = await getEvent(id);
    const start =
      body.start ?? existing.start?.dateTime ?? existing.start?.date ?? "";
    const end =
      body.end ?? existing.end?.dateTime ?? existing.end?.date ?? "";

    if (!start || !end) {
      return NextResponse.json(
        { error: "Missing required start and end fields" },
        { status: 400 }
      );
    }

    const isAllDay = body.isAllDay ?? !existing.start?.dateTime;
    const currentProvider = getStoredMeetingProvider(existing);
    let meetingProvider = body.meetingProvider ?? currentProvider;
    if (isAllDay) {
      meetingProvider = "none";
    }

    const existingZoomMeetingId = getZoomMeetingId(existing);
    // Motion keeps in sync only the Zoom meetings it made (a stored meeting
    // ID) and makes one only when the event is switched to Zoom. A Zoom link
    // that came with the event (an invite's, or one added from an email)
    // reads as Zoom too; moving or editing the event leaves that meeting be.
    const zoomCameWithEvent =
      meetingProvider === "zoom" && !existingZoomMeetingId && currentProvider === "zoom";
    const existingPrivate = getMotionPrivateProps(existing);
    const nextSummary = body.summary ?? existing.summary ?? undefined;
    const nextDescription = body.description ?? existing.description ?? undefined;
    const nextLocation = body.location ?? existing.location ?? undefined;
    const nextTimeZone =
      body.timeZone ??
      existing.start?.timeZone ??
      existing.end?.timeZone ??
      undefined;

    let addGoogleMeet = false;
    let clearConferenceData = false;
    let zoomMeetingId: string | null = null;
    let zoomJoinUrl: string | null = null;
    let zoomStartUrl: string | null = null;

    if (zoomCameWithEvent) {
      // Nothing to make or sync: the link stays in the event as it is.
    } else if (meetingProvider === "zoom") {
      if (existingZoomMeetingId) {
        await updateZoomMeeting(existingZoomMeetingId, {
          topic: nextSummary ?? "(No title)",
          agenda: nextDescription || undefined,
          start,
          end,
          timeZone: nextTimeZone,
        });
        zoomMeetingId = existingZoomMeetingId;
        zoomJoinUrl = existingPrivate.amaru_zoom_join_url ?? null;
        zoomStartUrl = existingPrivate.amaru_zoom_start_url ?? null;
      } else {
        const zoomMeeting = await createZoomMeeting({
          topic: nextSummary ?? "(No title)",
          agenda: nextDescription || undefined,
          start,
          end,
          timeZone: nextTimeZone,
        });
        zoomMeetingId = zoomMeeting.meetingId;
        createdZoomMeetingId = zoomMeeting.meetingId;
        zoomJoinUrl = zoomMeeting.joinUrl || null;
        zoomStartUrl = zoomMeeting.startUrl || null;
      }

      if (existing.hangoutLink) {
        clearConferenceData = true;
      }
      addGoogleMeet = false;
    } else {
      if (existingZoomMeetingId) {
        await deleteZoomMeeting(existingZoomMeetingId);
      }

      if (meetingProvider === "google-meet" && !existing.hangoutLink && !isAllDay) {
        addGoogleMeet = true;
      }
      if (meetingProvider !== "google-meet" && existing.hangoutLink) {
        clearConferenceData = true;
      }
    }

    const updated = await updateEvent(id, {
      start,
      end,
      isAllDay,
      timeZone: nextTimeZone,
      summary: nextSummary,
      description: nextDescription,
      location: nextLocation,
      attendees:
        body.attendees ??
        ((existing.attendees ?? [])
          .map((attendee) => attendee.email)
          .filter(Boolean) as string[]),
      recurrence: body.recurrence ?? existing.recurrence ?? undefined,
      addGoogleMeet,
      clearConferenceData,
      extendedPrivate:
        buildMotionPrivateProps(existingPrivate, {
          meetingProvider,
          zoomMeetingId,
          zoomJoinUrl,
          zoomStartUrl,
        }) ?? {},
    });

    return NextResponse.json(mapGoogleCalendarEvent(updated, id));
  } catch (error) {
    if (createdZoomMeetingId) {
      await deleteZoomMeeting(createdZoomMeetingId).catch(() => undefined);
    }
    if (error instanceof ZoomConfigurationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to update calendar event";
    console.error("[calendar/events/:id] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const { id } = await params;
    const existing = await getEvent(id);
    const zoomMeetingId = getZoomMeetingId(existing);
    if (zoomMeetingId) {
      await deleteZoomMeeting(zoomMeetingId);
    }
    await deleteEvent(id);
    return NextResponse.json({ ok: true, id });
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to delete calendar event";
    console.error("[calendar/events/:id] DELETE error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
