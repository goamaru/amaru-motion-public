import {
  MAX_TOTAL_ATTACHMENT_BYTES,
  type EmailAttachment,
} from "./email-attachments";
import { collectForwardAttachments } from "./google-gmail";

/** Raised when a message's parts exceed what Gmail will carry. */
export class ForwardTooLargeError extends Error {
  readonly totalBytes: number;

  constructor(totalBytes: number) {
    const limitMb = Math.floor(MAX_TOTAL_ATTACHMENT_BYTES / (1024 * 1024));
    super(
      `This forward carries ${Math.round(totalBytes / (1024 * 1024))} MB of attachments, over the ${limitMb} MB limit. Remove an attachment, or share the files by link instead.`
    );
    this.name = "ForwardTooLargeError";
    this.totalBytes = totalBytes;
  }
}

/**
 * Combine what the sender attached with what a forwarded message carries.
 *
 * Shared by the immediate-send and outbox routes on purpose: two copies of
 * this rule would eventually disagree about what a forward includes, and the
 * one that forgot would drop the original's files silently.
 *
 * The forwarded parts come first so they read as the original's contents,
 * with anything the sender added after.
 */
export async function withForwardedAttachments(
  attachments: EmailAttachment[],
  forwardFromMessageId: string | undefined
): Promise<EmailAttachment[]> {
  if (!forwardFromMessageId) return attachments;

  const forwarded = await collectForwardAttachments(forwardFromMessageId);
  const combined = [...forwarded, ...attachments];

  const totalBytes = combined.reduce(
    (sum, attachment) => sum + attachment.content.length,
    0
  );
  if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    throw new ForwardTooLargeError(totalBytes);
  }

  return combined;
}
