import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { normalizeAddressHeader } from "@/lib/email-addresses";
import {
  listDrafts,
  createDraft,
  getDraft,
  type EmailMode,
} from "@/lib/google-gmail";
import { parseEmailRequest } from "@/lib/email-request";
import {
  ForwardTooLargeError,
  withForwardedAttachments,
} from "@/lib/email-forward-parts";
import { errorForLog } from "@/lib/log-error";

const MAX_DRAFTS = 25;

/** `?limit` as a count of drafts, kept within 1 to 25. Missing or not a number: all 25. */
function draftLimit(raw: string | null): number {
  const limit = Number.parseInt(raw ?? "", 10);
  return Number.isNaN(limit) ? MAX_DRAFTS : Math.min(Math.max(limit, 1), MAX_DRAFTS);
}

/**
 * GET /api/email/drafts — List drafts. Each one listed costs a Gmail call, so `?limit=`
 * (1 to 25, default 25) lets a caller that needs only a few ask for fewer.
 */
export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const drafts = await listDrafts(draftLimit(new URL(req.url).searchParams.get("limit")));
    return NextResponse.json(drafts);
  } catch (error) {
    console.error("Failed to list drafts:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to list drafts" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/email/drafts — Create a new draft.
 * Body: { to, subject, body?, htmlBody?, cc?, threadId?, inReplyTo?, references?, mode? }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const {
      to,
      subject,
      body,
      htmlBody,
      cc,
      bcc,
      threadId,
      inReplyTo,
      references,
      mode,
      attachments,
      forwardFromMessageId,
    } = await parseEmailRequest(req);

    const normalizedTo = normalizeAddressHeader(to);
    const normalizedBcc = bcc ? normalizeAddressHeader(bcc) : "";
    const normalizedCc = cc ? normalizeAddressHeader(cc) : "";

    const plainBody = typeof body === "string" ? body : "";
    const richBody = typeof htmlBody === "string" ? htmlBody : undefined;

    /* A forward keeps the original's parts, so the quoted body's `cid:`
       references still resolve once it reaches the recipient. Attaching them
       to the draft means every later save, schedule and send carries them
       without any further special handling. */
    let outgoingAttachments;
    try {
      outgoingAttachments = await withForwardedAttachments(
        attachments,
        forwardFromMessageId
      );
    } catch (error) {
      if (error instanceof ForwardTooLargeError) {
        return NextResponse.json({ error: error.message }, { status: 413 });
      }
      throw error;
    }

    const result = await createDraft({
      to: normalizedTo,
      subject,
      body: plainBody,
      htmlBody: richBody,
      bcc: normalizedBcc || undefined,
      attachments: outgoingAttachments,
      cc: normalizedCc || undefined,
      threadId,
      inReplyTo,
      references,
      mode: mode as EmailMode | undefined,
    });

    return NextResponse.json(await getDraft(result.draftId), { status: 201 });
  } catch (error) {
    console.error("Failed to create draft:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create draft" },
      { status: 500 }
    );
  }
}
