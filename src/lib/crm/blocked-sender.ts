import { splitAddressHeader } from "@/lib/email-addresses";
import { messageKind, neverTracked } from "./filters";
import { normalizeEmail } from "./identity";
import type { SourceMessage } from "./sync/contracts";

/** A Never track entry that Spam on a Today card also blocked, and when. */
export interface BlockedSender {
  kind: "email" | "domain";
  value: string;
  blocked_at: Date;
}

/** What the rule reads of an email. */
type Email = Pick<SourceMessage, "labels" | "headers" | "sentAt">;

/** The address in one piece of a header line: the one in angle brackets when
 * there is one, never an address written into the name before it. */
function addressIn(piece: string): string | null {
  const bracketed = piece.match(/<([^<>]*)>\s*$/);
  return normalizeEmail(bracketed ? bracketed[1] : piece);
}

/** The address an email is from. A From line that holds more than one
 * address has no certain sender, and reads as none. */
function sender(from: string): string | null {
  const pieces = splitAddressHeader(from).filter((piece) => piece.includes("@"));
  return pieces.length === 1 ? addressIn(pieces[0]) : null;
}

/** Everyone an email was written to, To and Cc. */
function recipients(email: Email): string[] {
  return splitAddressHeader(`${email.headers.to},${email.headers.cc}`).flatMap(
    (piece) => addressIn(piece) ?? [],
  );
}

/** His own email, by the three signs the CRM goes by when it files a thread. */
function isHis(email: Email, own: string[]): boolean {
  if (email.labels.includes("SENT")) return true;
  const from = sender(email.headers.from);
  return !!from && (own.includes(from) || from.endsWith("@goamaru.com"));
}

/**
 * Whether Motion moves this email to Gmail's Spam (D36): it is from an
 * address or domain Spam blocked, it arrived after that block, and it still
 * sits in the Inbox. Only who it is from counts, so an email that copies them
 * stays, and so does his own. One already in Spam or Trash is left alone, and
 * so is one he, or a filter of his, has taken out of the Inbox.
 *
 * `conversation` is the thread the email is in. Once he has written to them
 * in it since blocking them, what they send there is an answer he asked for,
 * and it stays; only a later block that covers them ends that. His word is an
 * email Gmail holds as sent, so not a draft, and not an automatic reply: an
 * out-of-office is nobody's word. "To them" is anyone the same entry covers,
 * so with a firm blocked, a colleague's answer counts. What he wrote to
 * someone else in the thread doesn't, so a blocked sender who writes into his
 * conversation with other people is still moved.
 */
export function blockedEmail(
  message: Email,
  blocked: BlockedSender[],
  own: string[],
  conversation: Email[] = [],
): boolean {
  const { labels } = message;
  if (
    !labels.includes("INBOX") ||
    labels.includes("SPAM") ||
    labels.includes("TRASH")
  )
    return false;
  const from = sender(message.headers.from);
  if (!from || isHis(message, own)) return false;
  const arrived = Date.parse(message.sentAt);
  // What he sent in this conversation himself: when, and to whom.
  const hisWords = conversation
    .filter(
      (email) =>
        email.labels.includes("SENT") &&
        !email.labels.includes("DRAFT") &&
        messageKind(email.headers) === "human",
    )
    .map((email) => ({
      sent: Date.parse(email.sentAt),
      to: recipients(email),
    }));
  return blocked.some((entry) => {
    const since = entry.blocked_at.getTime();
    return (
      neverTracked(from, entry) &&
      arrived > since &&
      !hisWords.some(
        (word) =>
          word.sent > since && word.to.some((to) => neverTracked(to, entry)),
      )
    );
  });
}
