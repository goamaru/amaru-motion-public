import { extractEmail, splitAddressHeader } from "@/lib/email-addresses";

/**
 * Who an AI draft is written to: the person its greeting names, and whose
 * contact history and calendar holds it uses.
 *
 * A reply goes to the To line the reply card or composer sends — on Arturo's
 * own unanswered follow-up, the people it went to rather than himself — and to
 * the sender only when none came, as with KITT. New mail has only its To line.
 * Any other mode keeps the sender of the message in hand.
 */
export function draftRecipientAddress(context?: {
  mode?: string;
  recipientHeader?: string;
  replyingTo?: { from: string };
}): string {
  const sent = context?.recipientHeader?.trim() ?? "";
  if (context?.mode === "new" || (context?.mode === "reply" && sent)) {
    return firstAddress(sent);
  }
  return firstAddress(context?.replyingTo?.from ?? "");
}

/**
 * The first address on a header, whole. A bare comma in a display name
 * ("Varga, Aaron <a.varga@example.com>") splits off a piece that addresses no
 * one; it belongs to the address after it.
 */
function firstAddress(header: string): string {
  const pieces: string[] = [];
  for (const piece of splitAddressHeader(header)) {
    pieces.push(piece);
    if (extractEmail(piece).includes("@")) break;
  }
  return pieces.join(", ");
}
