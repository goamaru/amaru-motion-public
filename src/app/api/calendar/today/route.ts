import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getSchedulingTimeZone } from "@/lib/calendar-busy";
import { mapGoogleCalendarEvent } from "@/lib/calendar-events";
import { listEvents } from "@/lib/google-calendar";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import { zonedDay } from "@/lib/time-zones";
import type { CalendarEvent } from "@/lib/types";

export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    // The user's today, not the server's UTC one.
    const today = zonedDay(new Date(), await getSchedulingTimeZone());

    const rawEvents = await listEvents(today.start, today.end);

    const events: CalendarEvent[] = rawEvents
      .filter((e) => e.status !== "cancelled")
      .map((e) => mapGoogleCalendarEvent(e));

    return NextResponse.json(events);
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to fetch calendar";
    console.error("[calendar/today] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
