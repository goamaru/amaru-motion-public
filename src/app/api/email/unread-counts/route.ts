import { gmailQuotaResponse } from "@/lib/gmail-quota";
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getUnreadCounts } from "@/lib/google-gmail";
import { errorForLog } from "@/lib/log-error";

/**
 * GET /api/email/unread-counts — unread totals per folder, from Gmail.
 *
 * The list can only ever count the page it has loaded, which answers a
 * narrower question than the badge appears to ask.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    return NextResponse.json({ counts: await getUnreadCounts() });
  } catch (error) {
    const quotaResponse = gmailQuotaResponse(error);
    if (quotaResponse) return quotaResponse;
    console.error("Failed to fetch unread counts:", errorForLog(error));
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch unread counts",
      },
      { status: 500 }
    );
  }
}
