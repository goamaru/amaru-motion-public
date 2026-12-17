import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  getEmailSnooze,
  removeEmailSnooze,
  upsertEmailSnooze,
} from "@/lib/email-snoozes";

function normalizeFutureDate(input: unknown): string | null {
  if (typeof input !== "string" || !input.trim()) return null;
  const value = new Date(input);
  if (Number.isNaN(value.getTime())) return null;
  if (value.getTime() <= Date.now()) return null;
  return value.toISOString();
}

export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const threadId = req.nextUrl.searchParams.get("threadId")?.trim();
    if (!threadId) {
      return NextResponse.json({ error: "threadId is required" }, { status: 400 });
    }

    const snooze = await getEmailSnooze(threadId);
    return NextResponse.json(snooze);
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to load email snooze",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = (await req.json().catch(() => null)) as
      | {
          threadId?: string;
          messageId?: string;
          subject?: string;
          snoozeUntil?: string;
        }
      | null;

    const threadId = body?.threadId?.trim();
    const messageId = body?.messageId?.trim();
    const subject = body?.subject?.trim();
    const snoozeUntil = normalizeFutureDate(body?.snoozeUntil);

    if (!threadId || !messageId || !subject || !snoozeUntil) {
      return NextResponse.json(
        {
          error:
            "threadId, messageId, subject, and a future snoozeUntil timestamp are required",
        },
        { status: 400 }
      );
    }

    const snooze = await upsertEmailSnooze({
      threadId,
      messageId,
      subject,
      snoozeUntil,
    });

    return NextResponse.json(snooze, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to snooze email",
      },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const queryThreadId = req.nextUrl.searchParams.get("threadId")?.trim();
    const body = queryThreadId
      ? null
      : ((await req.json().catch(() => null)) as { threadId?: string } | null);
    const threadId = queryThreadId ?? body?.threadId?.trim();

    if (!threadId) {
      return NextResponse.json({ error: "threadId is required" }, { status: 400 });
    }

    await removeEmailSnooze(threadId);
    return NextResponse.json({ ok: true, threadId });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to clear email snooze",
      },
      { status: 500 }
    );
  }
}
