import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getDayAvailability, parseDateKey } from "@/lib/calendar-day";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";

/**
 * GET /api/calendar/day?date=YYYY-MM-DD&min=30
 *
 * One day's events and open windows, for the availability picker: "click on
 * Monday and see what I have on Monday" without leaving the form.
 */
export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  const date = req.nextUrl.searchParams.get("date") ?? "";
  if (!parseDateKey(date)) {
    return NextResponse.json(
      { error: "date must be YYYY-MM-DD" },
      { status: 400 }
    );
  }
  const minParam = Number(req.nextUrl.searchParams.get("min") ?? "30");

  try {
    const availability = await getDayAvailability({
      date,
      minDurationMinutes: Number.isFinite(minParam) ? minParam : 30,
    });
    return NextResponse.json(availability);
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to load the day";
    console.error("[calendar/day] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
