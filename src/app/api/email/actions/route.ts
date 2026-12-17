import { gmailQuotaResponse } from "@/lib/gmail-quota";
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  toggleStar,
  toggleThreadStar,
  archiveMessage,
  archiveThread,
  trashMessage,
  trashThread,
  untrashMessage,
  untrashThread,
  setReadStatus,
  setThreadReadStatus,
  moveToLabel,
  moveThreadToLabel,
} from "@/lib/google-gmail";
import {
  isGoogleScopeError,
  isGoogleReauthError,
  GOOGLE_REAUTH_CODE,
} from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import { errorForLog } from "@/lib/log-error";

type EmailAction =
  | "star"
  | "unstar"
  | "archive"
  | "trash"
  | "untrash"
  | "read"
  | "unread"
  | "move";

const VALID_ACTIONS = new Set<EmailAction>([
  "star",
  "unstar",
  "archive",
  "trash",
  "untrash",
  "read",
  "unread",
  "move",
]);

/**
 * POST /api/email/actions — Perform an action on a message.
 * Body: { messageId: string, action: EmailAction }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const {
      messageId,
      threadId,
      action,
      addLabelIds,
      removeLabelIds,
      targetType = "message",
    } = await req.json();

    if (targetType !== "message" && targetType !== "thread") {
      return NextResponse.json(
        { error: "targetType must be 'message' or 'thread'" },
        { status: 400 }
      );
    }

    if (targetType === "message" && (!messageId || typeof messageId !== "string")) {
      return NextResponse.json(
        { error: "messageId is required" },
        { status: 400 }
      );
    }

    if (targetType === "thread" && (!threadId || typeof threadId !== "string")) {
      return NextResponse.json(
        { error: "threadId is required" },
        { status: 400 }
      );
    }

    if (!action || !VALID_ACTIONS.has(action)) {
      return NextResponse.json(
        { error: `Invalid action. Must be one of: ${[...VALID_ACTIONS].join(", ")}` },
        { status: 400 }
      );
    }

    switch (action) {
      case "star":
        if (targetType === "thread") {
          await toggleThreadStar(threadId, true);
        } else {
          await toggleStar(messageId, true);
        }
        break;
      case "unstar":
        if (targetType === "thread") {
          await toggleThreadStar(threadId, false);
        } else {
          await toggleStar(messageId, false);
        }
        break;
      case "archive":
        if (targetType === "thread") {
          await archiveThread(threadId);
        } else {
          await archiveMessage(messageId);
        }
        break;
      case "trash":
        if (targetType === "thread") {
          await trashThread(threadId);
        } else {
          await trashMessage(messageId);
        }
        break;
      case "untrash":
        if (targetType === "thread") {
          await untrashThread(threadId);
        } else {
          await untrashMessage(messageId);
        }
        break;
      case "read":
        if (targetType === "thread") {
          await setThreadReadStatus(threadId, true);
        } else {
          await setReadStatus(messageId, true);
        }
        break;
      case "unread":
        if (targetType === "thread") {
          await setThreadReadStatus(threadId, false);
        } else {
          await setReadStatus(messageId, false);
        }
        break;
      case "move":
        if (!addLabelIds || !Array.isArray(addLabelIds)) {
          return NextResponse.json(
            { error: "addLabelIds array is required for move action" },
            { status: 400 }
          );
        }
        if (targetType === "thread") {
          await moveThreadToLabel(threadId, addLabelIds, removeLabelIds ?? []);
        } else {
          await moveToLabel(messageId, addLabelIds, removeLabelIds ?? []);
        }
        break;
    }

    return NextResponse.json({ ok: true, action, messageId, threadId, targetType });
  } catch (error) {
    const quotaResponse = gmailQuotaResponse(error);
    if (quotaResponse) return quotaResponse;
    console.error("Email action failed:", errorForLog(error));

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
      { error: error instanceof Error ? error.message : "Action failed" },
      { status: 500 }
    );
  }
}
