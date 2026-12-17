/** Pure helpers for the conversation-history pane. No React, no I/O. */

import { extractEmail, parseAddressHeader } from "./email-addresses";
import { isDraftMessage } from "./hubspot-counterparty";

/**
 * The message the reading pane should show once a thread has been re-fetched.
 *
 * A refresh must not move the reader: when a reply arrives mid-read the message
 * they were on is still theirs to finish. Only a message that has left the
 * thread entirely (deleted elsewhere) hands the pane to the newest one.
 */
export function resolveActiveThreadMessageId(
  threadMessages: readonly { id: string }[],
  activeMessageId: string | null
): string | null {
  if (
    activeMessageId &&
    threadMessages.some((message) => message.id === activeMessageId)
  ) {
    return activeMessageId;
  }

  return threadMessages[threadMessages.length - 1]?.id ?? null;
}

/**
 * The message a thread's reply, forward and meta actions act on: its newest.
 *
 * The reading pane used to hold whichever message was newest when the thread
 * was opened, so once someone else wrote in, the reply card kept their name and
 * — worse — kept addressing the reply to them. Following the thread means Reply
 * answers the latest word in the conversation, as it does in Gmail.
 *
 * Two things it refuses to do: move while a reply is being written, because the
 * recipient must not change under someone mid-sentence; and blank the pane on
 * an empty result, which would throw away a readable message over a hiccup.
 *
 * An unsent Gmail draft is skipped: it sits in the thread newest of all, but it
 * is the user's own reply in progress — answering it addressed the reply to
 * the user and quoted their unsent words. A thread that is nothing but a draft
 * still shows that draft.
 */
export function resolveThreadActionMessage<T extends { id: string; labels?: string[] }>(
  messages: readonly T[],
  current: T | null,
  options?: { draftInProgress?: boolean }
): T | null {
  const sent = messages.filter((message) => !isDraftMessage(message.labels));
  const newest = sent[sent.length - 1] ?? messages[messages.length - 1];
  if (!newest) return current;
  // Holding still needs something to hold.
  if (options?.draftInProgress && current) return current;
  // A re-fetch rebuilds every object; handing back the identical one keeps
  // consumers from re-rendering when nothing actually changed.
  return current && current.id === newest.id ? current : newest;
}

/**
 * The thread list to hold in state after a fetch. A lone message is not a
 * conversation, so it collapses the history block away instead of offering a
 * switcher whose only entry is the message already being read.
 */
export function toThreadHistoryMessages<T>(fetched: readonly T[]): T[] {
  return fetched.length > 1 ? [...fetched] : [];
}

/**
 * The unsent reply the user left in this thread, newest first — Gmail allows
 * several. Only a draft whose draft id is known qualifies: without it the draft
 * can be read but never saved back to, sent or discarded.
 */
export function findThreadReplyDraft<
  T extends { id: string; labels?: string[]; draftId?: string },
>(
  messages: readonly T[]
): T | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.draftId && isDraftMessage(message.labels)) return message;
  }
  return null;
}

/**
 * Whether a saved draft can go back into the pinned reply card without losing
 * anything. The card writes one plain reply to the people it answers
 * (`replyRecipients`, from buildReplyRecipients), with no copy, blind-copy or
 * file fields of its own — a draft holding more than that, or addressed to
 * anyone else, would quietly shed it on the next save or be labelled for the
 * wrong person, so it stays with the full composer.
 */
export function canResumeDraftInReplyCard(
  draft: {
    to: string;
    cc?: string;
    bcc?: string;
    mode: string;
    attachments: readonly unknown[];
  },
  replyRecipients: readonly string[]
): boolean {
  if (replyRecipients.length === 0 || draft.mode !== "reply") return false;
  if (draft.cc?.trim() || draft.bcc?.trim() || draft.attachments.length > 0) return false;

  const emails = (addresses: readonly string[]) =>
    new Set(addresses.map((address) => extractEmail(address).trim().toLowerCase()));
  const drafted = emails(
    parseAddressHeader(draft.to)
      .map((address) => address.email)
      // A bare comma in a display name ("Anthropic, PBC") splits off a
      // fragment that addresses no one.
      .filter((email) => email.includes("@"))
  );
  const answering = emails(replyRecipients);
  return drafted.size === answering.size && [...drafted].every((email) => answering.has(email));
}
