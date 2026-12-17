import { NextResponse, type NextRequest } from "next/server";
import {
  processDueEmailOutboxItems,
  reclaimStalledOutboxItems,
} from "@/lib/email-outbox";
import { errorForLog } from "@/lib/log-error";

/* Sending talks to Gmail for every queued message, which is far too slow for
   a static render and must never be cached. */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Drain the email outbox on a schedule.
 *
 * Queued mail used to leave only while the Email screen was open, because a
 * browser interval was the sole thing calling the send path. Closing the tab
 * left messages sitting in the queue until somebody opened Motion again.
 *
 * This runs without a session, so it identifies itself with a shared secret
 * rather than a signed-in user, and sends each message as the account that
 * composed it (see `deliverRow`).
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;

  /* No secret configured means nobody may call this, never everybody:
     the endpoint sends mail, so an open door is the one failure mode worth
     refusing outright. */
  if (!secret) {
    console.error(
      "[cron] CRON_SECRET is not set, so the outbox worker will not run. Queued mail will only send while the Email screen is open."
    );
    return NextResponse.json(
      { error: "Scheduled sending is not configured." },
      { status: 503 }
    );
  }

  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    /* Before claiming new work, free anything a previous run stranded —
       otherwise an interrupted send is invisible forever. */
    const reclaimed = await reclaimStalledOutboxItems();
    const { processed } = await processDueEmailOutboxItems();

    if (processed > 0 || reclaimed > 0) {
      console.info(`[cron] outbox: sent ${processed}, recovered ${reclaimed}`);
    }

    return NextResponse.json({ processed, reclaimed });
  } catch (error) {
    console.error("[cron] Outbox worker failed:", errorForLog(error));
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to process scheduled emails",
      },
      { status: 500 }
    );
  }
}
