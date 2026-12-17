import type { DraftContext } from "@/lib/draft-prompt";
import { emailBodyToPlainText } from "@/lib/email-body-text";

/** A first draft needs the actual message, not only a subject or an unsent draft. */
export function canDraftFromThread(context?: DraftContext): boolean {
  const message = context?.replyingTo;
  return context?.mode === "reply"
    && typeof message?.body === "string"
    && !message.labels?.includes("DRAFT")
    && Boolean(emailBodyToPlainText(message.body).trim());
}
