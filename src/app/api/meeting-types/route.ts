import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  getMeetingTypeProfiles,
  MeetingTypeValidationError,
  saveMeetingTypeProfiles,
} from "@/lib/meeting-types";

export const dynamic = "force-dynamic";

export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    return NextResponse.json(await getMeetingTypeProfiles());
  } catch (error) {
    console.error("[meeting-types] GET failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not load meeting types",
      },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = (await request.json()) as { profiles?: unknown };
    const profiles = await saveMeetingTypeProfiles(body.profiles);
    return NextResponse.json(profiles);
  } catch (error) {
    if (error instanceof MeetingTypeValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[meeting-types] PUT failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not save meeting types",
      },
      { status: 500 }
    );
  }
}
