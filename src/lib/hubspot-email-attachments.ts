import type { EmailAttachment } from "./email-attachments";
import { getAttachment, getMessage } from "./google-gmail";

/**
 * Resolve attachment metadata and bytes on the server. The browser sends only
 * the Gmail message id; filenames, MIME types, and attachment ids come from
 * Gmail so they cannot drift from the message being logged.
 */
export async function loadGmailAttachmentsForHubSpot(
  messageId: string
): Promise<EmailAttachment[]> {
  const message = await getMessage(messageId);
  const attachments: EmailAttachment[] = [];

  // Download sequentially to avoid holding several concurrent Gmail responses
  // in memory for attachment-heavy messages.
  for (const attachment of message.attachments) {
    attachments.push({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      content: await getAttachment(messageId, attachment.attachmentId),
    });
  }

  return attachments;
}
