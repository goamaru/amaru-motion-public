import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  cancelEmailOutboxItem,
  queueEmail,
} from "@/lib/email-outbox";
import {
  deleteDraft,
  getDraftForDelivery,
} from "@/lib/google-gmail";
import { ensureHtmlEmailBody, htmlToPlainText } from "@/lib/email-format";
import { errorForLog } from "@/lib/log-error";

/**
 * POST /api/email/drafts/[id]/schedule
 *
 * Queues the current Gmail draft through Motion's 60-second undo window, then
 * removes the Gmail draft only after the outbox has accepted a durable copy.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  const { id } = await params;
  let queuedId: string | null = null;
  const payload = await req.json().catch(() => null);
  const sendAt =
    typeof payload?.sendAt === "string" && payload.sendAt.trim()
      ? payload.sendAt.trim()
      : undefined;

  try {
    const { draft, attachments } = await getDraftForDelivery(id);
    // Queued with nobody on it, Gmail would refuse it at send time and the
    // outbox would retry for hours. The draft stays, to be finished.
    if (![draft.to, draft.cc, draft.bcc].some((line) => line?.trim())) {
      return NextResponse.json({ error: "Add someone to send this to." }, { status: 400 });
    }
    const htmlBody = ensureHtmlEmailBody(draft.body);
    const queued = await queueEmail({
      to: draft.to,
      cc: draft.cc || undefined,
      bcc: draft.bcc || undefined,
      subject: draft.subject,
      body: htmlToPlainText(draft.body),
      htmlBody: htmlBody || undefined,
      attachments,
      // A brand-new Gmail draft owns a provisional thread id that disappears
      // when the draft is deleted. Replies/forwards must keep their real
      // conversation id; new messages must let Gmail create one at send time.
      threadId: draft.mode === "new" ? undefined : draft.threadId || undefined,
      inReplyTo: draft.inReplyTo,
      references: draft.references,
      mode: draft.mode,
      ...(sendAt ? { sendAt } : { delaySeconds: 60 }),
    });
    queuedId = queued.id;

    await deleteDraft(id);
    return NextResponse.json(queued, { status: 201 });
  } catch (error) {
    if (queuedId) {
      try {
        await cancelEmailOutboxItem(queuedId);
      } catch (cancelError) {
        console.error("[api/email/drafts/[id]/schedule] Failed to cancel outbox item:", cancelError);
      }
    }
    console.error("[api/email/drafts/[id]/schedule] Failed to schedule draft:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to schedule draft" },
      { status: 500 }
    );
  }
}
