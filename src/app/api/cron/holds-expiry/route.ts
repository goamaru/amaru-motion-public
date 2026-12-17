import { NextResponse, type NextRequest } from "next/server";
import { releaseElapsedHoldSlots } from "@/lib/hold-expiry";
import { reconcileConfirmedHolds } from "@/lib/hold-reconcile";
import { runAsUser } from "@/lib/acting-user";
import { listPendingHoldOwners } from "@/lib/hold-ownership";
import { errorForLog } from "@/lib/log-error";

/* Talks to Google Calendar per released slot — never cacheable. */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Release calendar holds whose offered times have passed.
 *
 * Same contract as the outbox worker: identifies itself with CRON_SECRET
 * rather than a session, and refuses to run open when the secret is absent —
 * this endpoint deletes calendar events, so an open door is the one failure
 * worth refusing outright. Hourly in vercel.json; nothing here is
 * minute-critical.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;

  if (!secret) {
    console.error(
      "[cron] CRON_SECRET is not set, so the holds-expiry sweeper will not run. Stale holds will keep blocking the calendar."
    );
    return NextResponse.json(
      { error: "Hold expiry is not configured." },
      { status: 503 }
    );
  }

  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { ownerIds, unowned } = await listPendingHoldOwners();
    const result = {
      scanned: 0,
      slotsReleased: 0,
      holdsExpired: 0,
      failures: [] as string[],
    };
    const reconciled = {
      scanned: 0,
      adopted: 0,
      failures: [] as string[],
    };

    // Cron has no session. Carry each hold owner explicitly so Google Calendar
    // deletes from the same account that created the hold.
    for (const ownerId of ownerIds) {
      await runAsUser(ownerId, async () => {
        // Adopt confirmations first: a meeting the prospect booked elsewhere
        // releases the whole hold before its remaining slots are judged.
        const ownerReconciled = await reconcileConfirmedHolds();
        reconciled.scanned += ownerReconciled.scanned;
        reconciled.adopted += ownerReconciled.adopted;
        reconciled.failures.push(...ownerReconciled.failures);

        const ownerResult = await releaseElapsedHoldSlots();
        result.scanned += ownerResult.scanned;
        result.slotsReleased += ownerResult.slotsReleased;
        result.holdsExpired += ownerResult.holdsExpired;
        result.failures.push(...ownerResult.failures);
      });
    }

    if (unowned > 0) {
      console.error(
        `[cron] holds-expiry: ${unowned} pending hold(s) have no owner and were left untouched.`
      );
    }

    if (
      reconciled.adopted > 0 ||
      result.slotsReleased > 0 ||
      result.failures.length > 0 ||
      unowned > 0
    ) {
      console.info(
        `[cron] holds-expiry: adopted ${reconciled.adopted} booked meeting(s), released ${result.slotsReleased} slot(s), expired ${result.holdsExpired} hold(s)` +
          (result.failures.length + reconciled.failures.length > 0
            ? `, ${result.failures.length + reconciled.failures.length} failed (will retry)`
            : "")
      );
    }
    return NextResponse.json({
      ...result,
      adopted: reconciled.adopted,
      reconcileFailures: reconciled.failures,
      unowned,
    });
  } catch (error) {
    console.error("[cron] Holds-expiry sweeper failed:", errorForLog(error));
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to expire holds",
      },
      { status: 500 }
    );
  }
}
