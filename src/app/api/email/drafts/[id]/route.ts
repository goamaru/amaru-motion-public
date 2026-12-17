import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { normalizeAddressHeader } from "@/lib/email-addresses";
import {
  getDraft,
  updateDraft,
  sendDraft,
  deleteDraft,
  isGoogleApiNotFound,
} from "@/lib/google-gmail";
import { rememberEmailRecipients } from "@/lib/email-contacts";
import { parseEmailRequest } from "@/lib/email-request";
import { errorForLog } from "@/lib/log-error";

/**
 * GET /api/email/drafts/[id] — Get full draft content for editing.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await params;
    const draft = await getDraft(id);
    return NextResponse.json(draft);
  } catch (error) {
    console.error("Failed to get draft:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to get draft" },
      // Sent or deleted since its conversation was read: gone, not broken.
      { status: isGoogleApiNotFound(error) ? 404 : 500 }
    );
  }
}

/**
 * PATCH /api/email/drafts/[id] — Update a draft.
 * Body: { to, subject, body?, htmlBody?, cc?, threadId? }
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await params;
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
      keepAttachmentIds,
      attachments,
    } =
      await parseEmailRequest(req);
    const normalizedTo = normalizeAddressHeader(to);
    const normalizedBcc = bcc ? normalizeAddressHeader(bcc) : "";
    const normalizedCc = cc ? normalizeAddressHeader(cc) : "";

    const result = await updateDraft(id, {
      to: normalizedTo,
      subject,
      body: typeof body === "string" ? body : "",
      htmlBody: typeof htmlBody === "string" ? htmlBody : undefined,
      bcc: normalizedBcc || undefined,
      attachments,
      cc: normalizedCc || undefined,
      threadId,
      inReplyTo,
      references,
      mode,
      keepAttachmentIds,
    });
    return NextResponse.json(result);
  } catch (error) {
    console.error("Failed to update draft:", errorForLog(error));
    // Sent or deleted in another Gmail window: the caller can file a new one.
    if (isGoogleApiNotFound(error)) {
      return NextResponse.json(
        { error: "This draft is no longer in Gmail." },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update draft" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/email/drafts/[id] — Send a draft.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await params;
    const draft = await getDraft(id);
    const result = await sendDraft(id);

    try {
      await rememberEmailRecipients([draft.to, draft.cc]);
    } catch (contactError) {
      console.error("[api/email/drafts/[id]] Failed to save recipients:", contactError);
    }

    return NextResponse.json(result);
  } catch (error) {
    console.error("Failed to send draft:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to send draft" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/email/drafts/[id] — Delete a draft.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await params;
    await deleteDraft(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Failed to delete draft:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to delete draft" },
      { status: 500 }
    );
  }
}
