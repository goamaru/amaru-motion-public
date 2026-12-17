/* Drafts inside a conversation, shared by the Email screen's reply card and
   the CRM's Today reply box. Gmail keeps an unsent reply inside its
   conversation; it goes back into the reply box only when the box can hold it
   whole, and otherwise stays with Email's full composer. */

import { buildReplyRecipients } from "@/lib/email-inbox-helpers";
import { canResumeDraftInReplyCard } from "@/lib/email-thread-view";
import { ensureHtmlEmailBody, htmlToPlainText } from "@/lib/email-format";
import { sanitizeDraftWritingForEditor } from "@/lib/email-html";
import { hasSameContent, isUntouchedQuote, splitDraftAtQuote } from "@/lib/email-draft-sections";
import { isDraftMessage } from "@/lib/hubspot-counterparty";
import { buildReplyComposerBody } from "@/lib/email-reply";
import type { FullMessage } from "@/lib/google-gmail";
import type { GmailMessageAttachment } from "@/lib/gmail-message-parts";

export interface EditableGmailDraft {
  draftId: string;
  messageId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  threadId: string;
  inReplyTo?: string;
  references?: string;
  mode: "new" | "reply" | "reply-all" | "forward";
  attachments: GmailMessageAttachment[];
}

/** A draft that couldn't be read. A 404 means Gmail no longer has it. */
export class DraftLoadError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export async function fetchEditableDraft(draftId: string): Promise<EditableGmailDraft> {
  const res = await fetch(`/api/email/drafts/${encodeURIComponent(draftId)}`);
  const data = (await res.json().catch(() => null)) as
    | (EditableGmailDraft & { error?: string })
    | null;
  if (!res.ok || !data?.draftId) {
    throw new DraftLoadError(data?.error || `Failed to load draft (${res.status})`, res.status);
  }
  return data;
}

/**
 * The draft split for the reply card, when the card can hold it whole: a
 * plain reply to `replyTarget` whose writing is everything the user wrote.
 * The card keeps the tail out of sight, so the tail must be nothing but a
 * quote of a message in this thread; answers typed into the quote, or
 * writing below it, would vanish from view and go out unseen.
 */
export function replyCardDraftSplit(
  draft: EditableGmailDraft,
  replyTarget: FullMessage | null,
  thread: readonly FullMessage[],
  { myEmail, signature }: { myEmail: string; signature: string }
): { writing: string; tail: string } | null {
  const answering = replyTarget ? buildReplyRecipients(replyTarget, myEmail) : [];
  if (!canResumeDraftInReplyCard(draft, answering)) return null;
  const split = splitDraftAtQuote(ensureHtmlEmailBody(draft.body));
  // Into the live editor only once nothing in it can run — and only whole.
  const writing = sanitizeDraftWritingForEditor(split.writing).trim();
  if (!htmlToPlainText(writing).trim() || !hasSameContent(writing, split.writing)) return null;
  const quotable = thread
    .filter((message) => !isDraftMessage(message.labels))
    .map((message) => ({
      footer: buildReplyComposerBody(message, signature),
      body: message.body,
    }));
  return isUntouchedQuote(split.tail, quotable) ? { writing, tail: split.tail } : null;
}
