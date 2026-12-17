/* The reply card's envelope and sending, shared by the Email screen and the
   CRM's Today cards. Both send exactly the same reply: the user's writing,
   then the signature and the quoted original, threaded with In-Reply-To and
   References, through the same 60-second Outbox. */

import { htmlToPlainText, plainTextToHtml } from "@/lib/email-format";
import { buildReplyRecipients } from "@/lib/email-inbox-helpers";
import type { FullMessage } from "@/lib/google-gmail";
import type { EmailOutboxItem } from "@/lib/types";

/** Every send waits this long in Outbox, so it can still be cancelled. */
export const SEND_DELAY_SECONDS = 60;
export const MAX_CLIENT_ATTACHMENT_BYTES = 18 * 1024 * 1024;

type QuotedMessage = Pick<FullMessage, "body" | "snippet" | "date" | "from">;

export function buildReplyQuoteText(message: QuotedMessage): string {
  const sourceText = (message.body ? htmlToPlainText(message.body) : message.snippet)
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!sourceText) return "";

  return sourceText
    .split("\n")
    .map((line) => `> ${line.trimEnd()}`)
    .join("\n")
    .trim();
}

export function buildReplyComposerBody(message: QuotedMessage, signature: string): string {
  return [
    "<p><br/></p><p><br/></p><p><br/></p>",
    signature.trim() ? plainTextToHtml(`-- \n${signature}`) : "",
    buildReplyQuoteHtml(message),
  ].join("");
}

function buildReplyQuoteHtml(message: QuotedMessage): string {
  const quoteText = buildReplyQuoteText(message);
  const quoteHeader = message.date.trim()
    ? `On ${message.date}, ${message.from} wrote:`
    : `${message.from} wrote:`;

  return quoteText
    ? `<p><br/></p>${plainTextToHtml(`${quoteHeader}\n${quoteText}`)}`
    : "";
}

/** Build the References header for a reply: existing references + inReplyTo appended. */
export function buildReferences(existingReferences: string | undefined, inReplyTo: string): string {
  if (!existingReferences) return inReplyTo;
  return `${existingReferences} ${inReplyTo}`.trim();
}

/** Everything the pinned reply card sends besides its writing: the envelope,
 * and what goes below the writing (signature, quoted history). */
export interface ReplyCardEnvelope {
  threadId: string;
  to: string;
  subject: string;
  inReplyTo?: string;
  references?: string;
  tail: string;
}

/** How the card answers `message` before it has a Gmail draft of its own. */
export function freshReplyEnvelope(
  message: FullMessage,
  myEmail: string,
  signature: string
): ReplyCardEnvelope {
  const inReplyTo = message.messageId;
  return {
    threadId: message.threadId,
    // The sender — or, on the user's own message, the people it went to.
    to: buildReplyRecipients(message, myEmail).join(", "),
    subject: message.subject.startsWith("Re:") ? message.subject : `Re: ${message.subject}`,
    inReplyTo,
    references: inReplyTo ? buildReferences(undefined, inReplyTo) : undefined,
    tail: buildReplyComposerBody(message, signature),
  };
}

export function attachmentKey(file: Pick<File, "name" | "size" | "lastModified">): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

export function mergeAttachments(current: File[], next: File[]): File[] {
  const merged = [...current];
  const seen = new Set(current.map((file) => attachmentKey(file)));

  for (const file of next) {
    const key = attachmentKey(file);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(file);
  }

  return merged;
}

export interface EmailFormInput {
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  cc?: string;
  bcc?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  mode: "new" | "reply" | "reply-all" | "forward";
  delaySeconds?: number;
  attachments: File[];
  keepAttachmentIds?: string[];
  forwardFromMessageId?: string;
}

export function buildEmailFormData(input: EmailFormInput): FormData {
  const formData = new FormData();
  formData.set("to", input.to);
  formData.set("subject", input.subject);
  formData.set("body", input.body);
  if (input.htmlBody) formData.set("htmlBody", input.htmlBody);
  if (input.bcc) formData.set("bcc", input.bcc);
  if (input.cc) formData.set("cc", input.cc);
  if (input.threadId) formData.set("threadId", input.threadId);
  if (input.inReplyTo) formData.set("inReplyTo", input.inReplyTo);
  if (input.references) formData.set("references", input.references);
  formData.set("mode", input.mode);
  if (input.forwardFromMessageId) {
    formData.set("forwardFromMessageId", input.forwardFromMessageId);
  }
  if (typeof input.delaySeconds === "number") {
    formData.set("delaySeconds", String(input.delaySeconds));
  }

  input.attachments.forEach((file) => {
    formData.append("attachments", file, file.name);
  });
  if (input.keepAttachmentIds) {
    formData.set("attachmentSelection", "provided");
    input.keepAttachmentIds.forEach((attachmentId) => {
      formData.append("keepAttachmentIds", attachmentId);
    });
  }

  return formData;
}

/** The card's reply as a draft form: with `update`, the card's files are the
 * draft's whole set rather than copies kept alongside its earlier ones. */
export function replyDraftForm(
  envelope: ReplyCardEnvelope,
  htmlBody: string,
  attachments: File[],
  options: { update: boolean }
): FormData {
  return buildEmailFormData({
    to: envelope.to,
    subject: envelope.subject,
    body: htmlToPlainText(htmlBody).trim(),
    htmlBody,
    threadId: envelope.threadId,
    inReplyTo: envelope.inReplyTo,
    references: envelope.references,
    mode: "reply",
    attachments,
    ...(options.update ? { keepAttachmentIds: [] } : {}),
  });
}

export type QueuedSend =
  | { ok: true; item: EmailOutboxItem | null }
  | { ok: false; message: string };

async function errorMessage(response: Response, fallback: string): Promise<string> {
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  return data?.error ?? fallback;
}

/** Schedule a send through Outbox: it leaves after SEND_DELAY_SECONDS unless
 * cancelled. A failure always comes back as a value the caller must show. */
export async function queueOutboxSend(
  input: Omit<EmailFormInput, "delaySeconds">
): Promise<QueuedSend> {
  try {
    const res = await fetch("/api/email/outbox", {
      method: "POST",
      body: buildEmailFormData({ ...input, delaySeconds: SEND_DELAY_SECONDS }),
    });

    if (!res.ok) {
      return { ok: false, message: await errorMessage(res, "Failed to schedule send") };
    }
    const item = (await res.json().catch(() => null)) as EmailOutboxItem | null;
    return { ok: true, item };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Failed to schedule send",
    };
  }
}

export type DraftSend =
  | { ok: true; item: EmailOutboxItem | null }
  | {
      ok: false;
      /** "gone": no longer in Gmail, so it may already have been sent.
       * "unconfirmed": the server may have queued it before the connection dropped. */
      reason: "gone" | "unconfirmed" | "failed";
      message: string;
      /** Saved into the draft before queueing failed: the message id Gmail
       * gave the draft for it (a new one with every save). */
      savedMessageId?: string;
    };

/** A reply written into a Gmail draft goes out as the composer sends one:
 * saved into the draft, then queued from it. The server deletes the draft
 * only once the outbox holds the reply, so it can never be sent twice. */
export async function sendReplyDraft(draftId: string, form: FormData): Promise<DraftSend> {
  const draftUrl = `/api/email/drafts/${encodeURIComponent(draftId)}`;
  let savedMessageId: string | undefined;
  try {
    const saved = await fetch(draftUrl, { method: "PATCH", body: form });
    if (saved.status === 404) {
      /* Gone from Gmail: sent from another window, or by an earlier Send
         here whose answer never arrived. Either way it may be on its way. */
      return {
        ok: false,
        reason: "gone",
        message:
          "This draft is no longer in Gmail — it may already have been sent. Check Outbox and Sent before sending it again.",
      };
    }
    if (!saved.ok) {
      return { ok: false, reason: "failed", message: await errorMessage(saved, "Failed to save draft") };
    }
    const draft = (await saved.json().catch(() => null)) as { messageId?: unknown } | null;
    if (typeof draft?.messageId === "string" && draft.messageId) savedMessageId = draft.messageId;
  } catch (error) {
    return {
      ok: false,
      reason: "failed",
      message: error instanceof Error ? error.message : "Failed to save draft",
    };
  }

  let res: Response;
  try {
    res = await fetch(`${draftUrl}/schedule`, { method: "POST" });
  } catch {
    return {
      ok: false,
      reason: "unconfirmed",
      message: "Couldn't confirm the reply was scheduled. Check Outbox before sending it again.",
      ...(savedMessageId ? { savedMessageId } : {}),
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      reason: "failed",
      message: await errorMessage(res, "Failed to schedule send"),
      ...(savedMessageId ? { savedMessageId } : {}),
    };
  }
  const item = (await res.json().catch(() => null)) as EmailOutboxItem | null;
  return { ok: true, item };
}

export type DraftSave = (
  | {
      ok: true;
      draftId: string | null;
      /** The message id Gmail gave the draft for this save: a new one each
       * time it is saved, here or anywhere else. */
      messageId: string | null;
    }
  | { ok: false; message: string }
) & {
  /** The draft it wrote into had been sent or deleted in another Gmail
   * window; the reply was saved as a new draft instead. */
  gone: boolean;
};

/** Save the card's reply as a Gmail draft: into the draft it already writes
 * into, or a new one. */
export async function saveReplyDraft(
  draftId: string | null,
  forms: { update: () => FormData; create: () => FormData }
): Promise<DraftSave> {
  const create = () => fetch("/api/email/drafts", { method: "POST", body: forms.create() });
  let gone = false;
  try {
    let res = draftId
      ? await fetch(`/api/email/drafts/${encodeURIComponent(draftId)}`, {
          method: "PATCH",
          body: forms.update(),
        })
      : await create();
    if (draftId && res.status === 404) {
      gone = true;
      res = await create();
    }
    const data = (await res.json().catch(() => null)) as {
      error?: unknown;
      draftId?: unknown;
      messageId?: unknown;
    } | null;
    if (!res.ok) {
      return {
        ok: false,
        gone,
        message:
          (data && typeof data.error === "string" && data.error) ||
          `Failed to save draft (${res.status})`,
      };
    }
    return {
      ok: true,
      gone,
      draftId: data && typeof data.draftId === "string" ? data.draftId : null,
      messageId: data && typeof data.messageId === "string" && data.messageId ? data.messageId : null,
    };
  } catch (err) {
    return { ok: false, gone, message: err instanceof Error ? err.message : "Failed to save draft" };
  }
}

/** Delete a Gmail draft the card wrote into. */
export async function deleteReplyDraft(
  draftId: string
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch(`/api/email/drafts/${encodeURIComponent(draftId)}`, {
      method: "DELETE",
    });
    if (!res.ok) return { ok: false, message: await errorMessage(res, "Failed to discard draft") };
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Failed to discard draft",
    };
  }
}
