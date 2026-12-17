import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { hasInboxArrivals, hasMailboxChanges } from "@/lib/google-gmail";
import { gmailQuotaResponse } from "@/lib/gmail-quota";

export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;
  const historyId = req.nextUrl.searchParams.get("historyId");
  if (!historyId || !/^\d{1,30}$/.test(historyId)) return NextResponse.json({ changed: true });
  // The Email screen asks about new inbox mail every five seconds, and about any change less often.
  const check = req.nextUrl.searchParams.get("scope") === "arrivals" ? hasInboxArrivals : hasMailboxChanges;
  try {
    return NextResponse.json({ changed: await check(historyId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return gmailQuotaResponse(error) ?? NextResponse.json({ error: "Unable to check for new mail" }, { status: 503 });
  }
}
