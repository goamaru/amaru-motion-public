/** Pure layout and header logic for the stacked thread view. No React, no I/O. */

import { extractEmail, splitAddressHeader } from "@/lib/email-addresses";

/**
 * Rows rendered before a long thread folds its middle away. Six keeps a normal
 * back-and-forth whole while stopping a fifty-message thread from becoming a
 * wall of headers.
 */
export const THREAD_STACK_VISIBLE_LIMIT = 6;

export interface ThreadStackRow<T> {
  message: T;
  expanded: boolean;
}

export interface ThreadStackView<T> {
  /** Oldest first, newest last — the order Gmail reads in. */
  rows: ThreadStackRow<T>[];
  /** Messages folded into the "earlier messages" control. */
  hiddenCount: number;
}

/** Arriving at a thread opens its newest message and leaves the rest closed. */
export function defaultExpandedIds<T extends { id: string }>(
  messages: readonly T[]
): string[] {
  const newest = messages[messages.length - 1];
  return newest ? [newest.id] : [];
}

/**
 * Lay a thread out as a stack.
 *
 * Order comes from the thread and nothing else: expanding or collapsing a
 * message changes only that message's own row, never its position or anyone
 * else's. The previous view swapped the message being read out of the list
 * entirely, so a click appeared to reshuffle the conversation.
 */
export function buildThreadStack<T extends { id: string }>(
  messages: readonly T[],
  expandedIds: ReadonlySet<string>,
  options?: { showEarlier?: boolean }
): ThreadStackView<T> {
  const foldsMiddle =
    !options?.showEarlier && messages.length > THREAD_STACK_VISIBLE_LIMIT;
  // The oldest message anchors the thread; the rest of the budget goes to the
  // newest messages, which is where an active conversation is actually read.
  const newestFrom = messages.length - (THREAD_STACK_VISIBLE_LIMIT - 1);

  const rows: ThreadStackRow<T>[] = [];
  let hiddenCount = 0;

  messages.forEach((message, index) => {
    const expanded = expandedIds.has(message.id);
    // An open message always keeps its row: newer mail arriving must not fold
    // away something the reader is part-way through.
    const visible =
      !foldsMiddle || expanded || index === 0 || index >= newestFrom;

    if (visible) rows.push({ message, expanded });
    else hiddenCount += 1;
  });

  return { rows, hiddenCount };
}

/** Open a closed message, or close an open one, leaving every other alone. */
export function toggleExpanded(
  expandedIds: ReadonlySet<string>,
  id: string
): Set<string> {
  const next = new Set(expandedIds);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** Return every distinct From/To/Cc address in header order. */
export function messageParticipantEmails(message: {
  senderEmail: string;
  toHeader: string;
  ccHeader?: string;
}): string[] {
  const values = [
    message.senderEmail,
    ...splitAddressHeader(message.toHeader),
    ...splitAddressHeader(message.ccHeader ?? ""),
  ];
  const seen = new Set<string>();
  const emails: string[] = [];

  for (const value of values) {
    const email = extractEmail(value).trim();
    const normalized = email.toLowerCase();
    if (!email || seen.has(normalized)) continue;
    seen.add(normalized);
    emails.push(email);
  }

  return emails;
}
