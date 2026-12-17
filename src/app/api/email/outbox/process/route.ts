import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { requireActingUserId } from "@/lib/acting-user";
import { processDueEmailOutboxItems } from "@/lib/email-outbox";

/**
 * Send this user's due mail immediately, so the outbox drains while they are
 * watching rather than waiting on the next scheduled run. Durability does not
 * depend on this route — the cron worker sends the same messages if the
 * screen is closed — so it only drains the caller's own mailbox.
 */
export async function POST() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const result = await processDueEmailOutboxItems({
      ownerId: await requireActingUserId(),
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to process scheduled emails",
      },
      { status: 500 }
    );
  }
}
