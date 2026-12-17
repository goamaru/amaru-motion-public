import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  FirefliesConfigurationError,
  importFirefliesActionItems,
  listRecentFirefliesMeetings,
  type FirefliesTaskDraftInput,
} from "@/lib/fireflies";

export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const meetings = await listRecentFirefliesMeetings();
    return NextResponse.json({ meetings });
  } catch (error) {
    if (error instanceof FirefliesConfigurationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    console.error("[fireflies] Failed to list meetings:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to load recent Fireflies meetings.",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = (await req.json()) as {
      meetingId?: string;
      selectedItemIds?: string[];
      taskOptions?: Record<string, FirefliesTaskDraftInput>;
    };

    if (!body.meetingId || !Array.isArray(body.selectedItemIds)) {
      return NextResponse.json(
        { error: "meetingId and selectedItemIds are required." },
        { status: 400 }
      );
    }

    const meetings = await listRecentFirefliesMeetings(8);
    const meeting = meetings.find((item) => item.id === body.meetingId);

    if (!meeting) {
      return NextResponse.json(
        { error: "Meeting not found in recent Fireflies transcripts." },
        { status: 404 }
      );
    }

    const result = await importFirefliesActionItems({
      meeting,
      selectedItemIds: body.selectedItemIds,
      taskOptions: body.taskOptions,
    });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof FirefliesConfigurationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    console.error("[fireflies] Failed to import action items:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to import Fireflies action items.",
      },
      { status: 500 }
    );
  }
}
