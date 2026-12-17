/**
 * Following an email through Outbox on the Email screen: when to ask Outbox
 * again, which emails have left it, and when a reply that left has reached its
 * conversation. Pure: no React, no I/O.
 */

import { htmlToPlainText } from "@/lib/email-format";
import type { EmailOutboxItem } from "@/lib/types";

/** A beat past the send time, so the server's clock has reached it too. */
const DUE_MARGIN_MS = 250;
/** While an email is mid-send, or overdue, check back this soon... */
const RECHECK_MS = 1_500;
/** ...unless it has been that way this long: a send that died part-way, or a
 * server that keeps failing, is not asked about every second and a half. */
const STUCK_AFTER_MS = 30_000;
const STUCK_RECHECK_MS = 15_000;
/** Even a send scheduled for tomorrow is looked at again this often, so a
 * change made on another screen shows up here. */
const MAX_WAIT_MS = 5 * 60_000;

const isWaiting = (item: EmailOutboxItem) =>
  item.status === "queued" || item.status === "sending";

/**
 * Emails that were waiting in Outbox and are no longer listed. Outbox lists
 * only what has not gone yet, so leaving it means sent — by this screen, by
 * Send now, by the scheduled worker or from another screen — unless it was
 * cancelled somewhere else. A failed email stays listed, so it is not here.
 */
export function departedOutboxItems(
  previous: readonly EmailOutboxItem[],
  next: readonly EmailOutboxItem[]
): EmailOutboxItem[] {
  const listed = new Set(next.map((item) => item.id));
  return previous.filter((item) => isWaiting(item) && !listed.has(item.id));
}

/** When a queued email may be sent: its send time, or its retry time if later. */
function dueAt(item: EmailOutboxItem): number {
  const sendAt = Date.parse(item.sendAt);
  const retryAt = item.nextRetryAt ? Date.parse(item.nextRetryAt) : NaN;
  return Number.isFinite(retryAt) ? Math.max(sendAt, retryAt) : sendAt;
}

/**
 * How long to wait before asking Outbox to send what is due, or null when
 * nothing is waiting. The screen sleeps until the earliest email is due
 * instead of asking every second through its whole undo window.
 */
export function nextOutboxCheckDelay(
  items: readonly EmailOutboxItem[],
  nowMs: number
): number | null {
  const waiting = items.filter(isWaiting);
  if (waiting.length === 0) return null;
  const recheckSince = (since: number) =>
    nowMs - since > STUCK_AFTER_MS ? STUCK_RECHECK_MS : RECHECK_MS;

  const sending = waiting.filter((item) => item.status === "sending");
  if (sending.length > 0) {
    // Claimed when last updated; the most recent claim sets the pace.
    return recheckSince(Math.max(...sending.map((item) => Date.parse(item.updatedAt) || nowMs)));
  }

  const due = Math.min(...waiting.map(dueAt));
  // Unreadable: check back soon rather than never.
  if (!Number.isFinite(due)) return RECHECK_MS;
  // Overdue: someone is already on it, or the clocks disagree.
  if (due <= nowMs) return recheckSince(due);
  return Math.min(due - nowMs + DUE_MARGIN_MS, MAX_WAIT_MS);
}

/** "42s" through the undo minute; "3h" for a send scheduled hours away. */
function formatWait(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 120) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.ceil(minutes / 60)}h`;
}

/** What an email in Outbox is doing, as the toolbar and its conversation say it. */
export function outboxStatusText(item: EmailOutboxItem, nowMs: number): string {
  if (item.status === "failed") {
    const attemptNote = item.attempts > 1 ? ` (${item.attempts} attempts)` : "";
    return item.lastError
      ? `Send failed${attemptNote}: ${item.lastError}`
      : `Send failed${attemptNote}`;
  }
  if (item.status === "sending") return "Sending now...";

  if (item.nextRetryAt) {
    const retryInMs = Date.parse(item.nextRetryAt) - nowMs;
    if (retryInMs > 0) {
      const attemptNote = item.attempts > 0 ? ` (attempt ${item.attempts} failed)` : "";
      return `Retrying in ${formatWait(retryInMs)}${attemptNote}${
        item.lastError ? ` — ${item.lastError}` : ""
      }`;
    }
  }

  const waitMs = Date.parse(item.sendAt) - nowMs;
  return waitMs > 0 ? `Sending in ${formatWait(waitMs)}` : "Sending now...";
}

/** A reply that left Outbox, still shown until its conversation has it. */
export interface LandingReply {
  item: EmailOutboxItem;
  departedAt: number;
  /** Left while an Undo was waiting on Outbox's answer: not yet known to be
   * sent, so it isn't shown as sending. */
  canceling?: boolean;
}

/** Gmail dates a sent email by its own clock, Outbox its queue by the
 * database's; allow the two that much disagreement, no more. */
const CLOCK_SKEW_MS = 10_000;

const isSent = (message: { labels?: string[] }) =>
  Boolean(message.labels?.includes("SENT")) && !message.labels?.includes("DRAFT");

/** A message's first words, as letters and digits: Gmail's snippet and the
 * reply's own text, compared this way, open alike. */
function openingWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 40);
}

/**
 * Which replies the conversation now holds as sent emails. A reply Outbox has
 * named Gmail's message for is found by that id. Otherwise it is a sent email
 * dated after the reply was queued — which is how a reply sent by the
 * scheduled worker or another screen is found, even when the conversation was
 * read before this screen knew it had gone — preferring one that opens with
 * the reply's words over a note sent from elsewhere in the same minute. Each
 * email answers for one reply only, earliest send first, and never for one
 * in `claimed`.
 */
export function matchSentReplies(
  replies: readonly EmailOutboxItem[],
  thread: readonly { id: string; labels?: string[]; date?: string; snippet?: string }[],
  claimed: ReadonlySet<string>
): Array<{ outboxId: string; messageId: string }> {
  const taken = new Set(claimed);
  const matches: Array<{ outboxId: string; messageId: string }> = [];
  const bySendTime = [...replies].sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt));
  for (const reply of bySendTime) {
    const queuedAt = Date.parse(reply.createdAt) - CLOCK_SKEW_MS;
    const candidates = thread.filter(
      (message) =>
        !taken.has(message.id) &&
        (reply.gmailMessageId
          ? message.id === reply.gmailMessageId
          : isSent(message) && Date.parse(message.date ?? "") >= queuedAt)
    );
    const opening = openingWords(htmlToPlainText(reply.htmlBody ?? ""));
    const sent =
      (opening &&
        candidates.find((message) => {
          const snippet = openingWords(message.snippet ?? "");
          return snippet.length > 0 && (snippet.startsWith(opening) || opening.startsWith(snippet));
        })) ||
      candidates[0];
    if (!sent) continue;
    taken.add(sent.id);
    matches.push({ outboxId: reply.id, messageId: sent.id });
  }
  return matches;
}
