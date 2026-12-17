import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { listEvents } from "@/lib/google-calendar";
import { errorForLog } from "@/lib/log-error";

/**
 * GET /api/integrations/hubspot/calendar-attendees?meet=<code>
 * Returns { attendees: string[] } for the event whose hangout link contains the
 * meet code. Best-effort: empty array when no event matches.
 */
export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  const meet = req.nextUrl.searchParams.get("meet");
  if (!meet) return NextResponse.json({ error: "meet code is required" }, { status: 400 });

  try {
    // Wide window around now — appointment emails reference past or upcoming events.
    const now = new Date();
    const timeMin = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
    const timeMax = new Date(now.getTime() + 120 * 24 * 60 * 60 * 1000);
    const events = await listEvents(timeMin, timeMax);
    const match = events.find((e) => (e.hangoutLink ?? "").includes(meet));
    const attendees = ((match?.attendees ?? [])
      .map((a) => a.email)
      .filter(Boolean)) as string[];
    return NextResponse.json({ attendees });
  } catch (error) {
    console.error("calendar-attendees route error:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to read calendar" },
      { status: 500 }
    );
  }
}
