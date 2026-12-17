import { gmailRetryAfter, gmailQuotaResponse, GMAIL_QUOTA_CODE } from "@/lib/gmail-quota";
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  parseBulkEmailTargets,
  runBulkEmailAction,
} from "@/lib/email-bulk-actions";
import {
  archiveThread,
  moveThreadToLabel,
  setThreadReadStatus,
  trashThread,
  untrashThread,
} from "@/lib/google-gmail";
import {
  GOOGLE_REAUTH_CODE,
  isGoogleReauthError,
  isGoogleScopeError,
} from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import { errorForLog } from "@/lib/log-error";

type BulkEmailAction = "archive" | "trash" | "untrash" | "read" | "unread" | "move";
const VALID_ACTIONS = new Set<BulkEmailAction>([
  "archive",
  "trash",
  "untrash",
  "read",
  "unread",
  "move",
]);

/**
 * POST /api/email/actions/bulk — Apply a triage action to up to 100 Gmail conversations.
 * Body: { action: "archive" | "trash" | "untrash" | "read" | "unread" | "move", targets: Array<{ messageId, threadId }> }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = await req.json();
    const action = body?.action;
    if (typeof action !== "string" || !VALID_ACTIONS.has(action as BulkEmailAction)) {
      return NextResponse.json(
        { error: "action must be archive, trash, untrash, read, unread, or move" },
        { status: 400 }
      );
    }

    // Move has the same Gmail semantics as the single-conversation action.
    const labelId = body?.labelId;
    if (action === "move" && (typeof labelId !== "string" ||
      !/^(?:INBOX|STARRED|IMPORTANT|Label_[A-Za-z0-9_-]+)$/.test(labelId))) {
      return NextResponse.json({ error: "Choose a valid folder or label destination" }, { status: 400 });
    }

    const parsedTargets = parseBulkEmailTargets(body?.targets);
    if (!parsedTargets.ok) {
      return NextResponse.json({ error: parsedTargets.error }, { status: 400 });
    }

    const result = await runBulkEmailAction(parsedTargets.targets, async (target) => {
      switch (action as BulkEmailAction) {
        case "move":
          await moveThreadToLabel(target.threadId, [labelId], labelId === "INBOX" ? [] : ["INBOX"]);
          break;
        case "archive":
          await archiveThread(target.threadId);
          break;
        case "trash":
          await trashThread(target.threadId);
          break;
        case "untrash":
          await untrashThread(target.threadId);
          break;
        case "read":
          await setThreadReadStatus(target.threadId, true);
          break;
        case "unread":
          await setThreadReadStatus(target.threadId, false);
          break;
      }
    });

    const quotaFailure = result.failed.find(({ error }) => gmailRetryAfter(error) !== null);
    const retryAfterSeconds = quotaFailure ? gmailRetryAfter(quotaFailure.error) : null;
    if (quotaFailure && result.succeeded.length === 0) return gmailQuotaResponse(quotaFailure.error)!;

    const authFailure = result.failed.find(
      ({ error }) => isGoogleScopeError(error) || isGoogleReauthError(error)
    );
    if (authFailure && result.succeeded.length === 0) {
      if (isGoogleScopeError(authFailure.error)) {
        return NextResponse.json(
          {
            error: "Google permissions are out of date. Reconnect Google to grant Gmail write access.",
            code: GOOGLE_REAUTH_CODE,
          },
          { status: 403 }
        );
      }
      return googleReauthResponse();
    }

    if (result.failed.length > 0) {
      console.error("Some bulk email actions failed", {
        action,
        failedThreadIds: result.failed.map(({ target }) => target.threadId),
      });
    }
    return NextResponse.json({
      ok: result.failed.length === 0,
      action,
      succeededThreadIds: result.succeeded.map((target) => target.threadId),
      failedThreadIds: result.failed.map(({ target }) => target.threadId),
      ...(authFailure ? { code: GOOGLE_REAUTH_CODE } : {}),
      ...(retryAfterSeconds ? { code: GMAIL_QUOTA_CODE, retryAfterSeconds } : {}),
    });
  } catch (error) {
    const quotaResponse = gmailQuotaResponse(error);
    if (quotaResponse) return quotaResponse;
    console.error("Bulk email action failed:", errorForLog(error));
    if (isGoogleScopeError(error)) {
      return NextResponse.json(
        {
          error: "Google permissions are out of date. Reconnect Google to grant Gmail write access.",
          code: GOOGLE_REAUTH_CODE,
        },
        { status: 403 }
      );
    }
    if (isGoogleReauthError(error)) {
      return googleReauthResponse();
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Bulk action failed" },
      { status: 500 }
    );
  }
}
