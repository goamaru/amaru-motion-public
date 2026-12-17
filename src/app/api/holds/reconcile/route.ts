import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { reconcileConfirmedHolds } from "@/lib/hold-reconcile";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";

export const dynamic = "force-dynamic";

/**
 * POST /api/holds/reconcile — adopt meetings the prospect booked outside
 * Motion. The Holds screen calls this when it opens so the ledger reflects
 * reality the moment you look at it; the hourly cron does the same unattended.
 */
export async function POST() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    return NextResponse.json(await reconcileConfirmedHolds());
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Could not reconcile holds";
    console.error("[holds/reconcile] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
