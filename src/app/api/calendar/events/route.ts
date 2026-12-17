import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { createEvent, listEvents } from "@/lib/google-calendar";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import { buildMotionPrivateProps, mapGoogleCalendarEvent } from "@/lib/calendar-events";
import type { MeetingProvider } from "@/lib/types";
import {
  ZoomConfigurationError,
  createZoomMeeting,
  deleteZoomMeeting,
} from "@/lib/zoom";

export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const start = req.nextUrl.searchParams.get("start");
    const end = req.nextUrl.searchParams.get("end");

    if (!start || !end) {
      return NextResponse.json(
        { error: "Missing required start and end query params" },
        { status: 400 }
      );
    }

    const startDate = new Date(start);
    const endDate = new Date(end);

    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      return NextResponse.json(
        { error: "Invalid start or end date" },
        { status: 400 }
      );
    }

    const rawEvents = await listEvents(startDate, endDate);
    const events = rawEvents
      .filter((event) => event.status !== "cancelled")
      .map((event) => mapGoogleCalendarEvent(event));

    return NextResponse.json(events);
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to fetch calendar";
    console.error("[calendar/events] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;
  let createdZoomMeetingId: string | null = null;
  try {
    const body = (await req.json()) as {
      summary?: string;
      description?: string | null;
      start?: string;
      end?: string;
      isAllDay?: boolean;
      timeZone?: string;
      location?: string | null;
      attendees?: string[];
      recurrence?: string[];
      addGoogleMeet?: boolean;
      meetingProvider?: MeetingProvider;
    };

    if (!body.summary?.trim() || !body.start || !body.end) {
      return NextResponse.json(
        { error: "summary, start, and end are required" },
        { status: 400 }
      );
    }

    let meetingProvider = body.meetingProvider ?? "none";
    if (body.isAllDay) {
      meetingProvider = "none";
    }

    let zoomMeetingId: string | null = null;
    let zoomJoinUrl: string | null = null;
    let zoomStartUrl: string | null = null;

    if (meetingProvider === "zoom") {
      const zoomMeeting = await createZoomMeeting({
        topic: body.summary.trim(),
        agenda: body.description?.trim() || undefined,
        start: body.start,
        end: body.end,
        timeZone: body.timeZone,
      });
      zoomMeetingId = zoomMeeting.meetingId;
      createdZoomMeetingId = zoomMeeting.meetingId;
      zoomJoinUrl = zoomMeeting.joinUrl || null;
      zoomStartUrl = zoomMeeting.startUrl || null;
    }

    const created = await createEvent({
      summary: body.summary.trim(),
      description: body.description?.trim() || undefined,
      location: body.location?.trim() || undefined,
      ...(body.isAllDay
        ? {
            start: { date: body.start.slice(0, 10) },
            end: { date: body.end.slice(0, 10) },
          }
        : {
            start: {
              dateTime: body.start,
              timeZone: body.timeZone || undefined,
            },
            end: {
              dateTime: body.end,
              timeZone: body.timeZone || undefined,
            },
          }),
      attendees: (body.attendees ?? [])
        .filter((email) => email.trim().length > 0)
        .map((email) => ({ email: email.trim() })),
      recurrence: body.recurrence?.length ? body.recurrence : undefined,
      extendedProperties: {
        private:
          buildMotionPrivateProps(undefined, {
            meetingProvider,
            zoomMeetingId,
            zoomJoinUrl,
            zoomStartUrl,
          }) ?? {},
      },
      ...(body.addGoogleMeet
        ? {
            conferenceData: {
              createRequest: {
                requestId: crypto.randomUUID(),
                conferenceSolutionKey: { type: "hangoutsMeet" },
              },
            },
          }
        : {}),
    });

    return NextResponse.json(mapGoogleCalendarEvent(created), { status: 201 });
  } catch (error) {
    if (createdZoomMeetingId) {
      await deleteZoomMeeting(createdZoomMeetingId).catch(() => undefined);
    }
    if (error instanceof ZoomConfigurationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to create calendar event";
    console.error("[calendar/events] POST error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
