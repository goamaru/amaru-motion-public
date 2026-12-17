import { gmailQuotaResponse } from "@/lib/gmail-quota";
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getThread, getThreadSummaries, refreshGmailThread } from "@/lib/google-gmail";
import { errorForLog } from "@/lib/log-error";

/**
 * GET /api/email/thread/[threadId]
 * Returns all messages in a Gmail thread, sorted oldest-first.
 * `?fresh=1` reads Gmail itself rather than a copy cached on this instance.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const startedAt = Date.now();

  try {
    const { threadId } = await params;

    if (!threadId?.trim()) {
      return NextResponse.json(
        { error: "Thread ID is required" },
        { status: 400 }
      );
    }

    const search = new URL(req.url).searchParams;
    const view = search.get("view");
    const fresh = search.get("fresh") === "1";
    if (fresh) await refreshGmailThread(threadId);
    const messages =
      view === "summary"
        ? await getThreadSummaries(threadId)
        : await getThread(threadId);

    console.info("[api/email/thread] GET", {
      threadId,
      view: view === "summary" ? "summary" : "full",
      count: messages.length,
      durationMs: Date.now() - startedAt,
    });

    return NextResponse.json(
      messages,
      fresh ? { headers: { "Cache-Control": "private, no-store" } } : undefined
    );
  } catch (error) {
    const quotaResponse = gmailQuotaResponse(error);
    if (quotaResponse) return quotaResponse;
    console.error("[email/thread] Failed to fetch thread:", errorForLog(error));
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch thread",
      },
      { status: 500 }
    );
  }
}
