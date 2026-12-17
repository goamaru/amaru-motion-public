import {
  MAX_REPLY_BODY_CHARS,
  MAX_THREAD_MESSAGES,
  MAX_THREAD_MESSAGE_CHARS,
  MAX_THREAD_TOTAL_CHARS,
  type DraftContext,
} from "@/lib/draft-prompt";
import { draftRecipientAddress } from "@/lib/draft-recipient";
import { extractDisplayName, extractEmail, formatAddress, splitAddressHeader } from "@/lib/email-addresses";
import { emailBodyToPlainText, splitQuotedEmailText } from "@/lib/email-body-text";
import { holdRecipientFromHeader } from "@/lib/email-holds";
import { buildReplyRecipients } from "@/lib/email-inbox-helpers";
import type { FullMessage } from "@/lib/google-gmail";

export interface ConversationMessage {
  id: string;
  from: string;
  to: string;
  cc: string;
  date: string;
  mine: boolean;
  answering: boolean;
  text: string;
}

export interface Conversation {
  subject: string;
  threadId?: string;
  /** Oldest first. */
  messages: ConversationMessage[];
  /** Who the reply goes to. */
  recipient: { name: string; email: string };
  /** Every kept message's text, for the repeat check. */
  allText: string;
}

const FORWARD_SUBJECT = /^\s*(?:fwd?|fw)\s*:/i;

function messageText(message: FullMessage): string {
  return FORWARD_SUBJECT.test(message.subject ?? "")
    ? emailBodyToPlainText(message.body ?? "")
    : splitQuotedEmailText(message.body ?? "").text;
}

function timeOf(message: FullMessage): number {
  const time = Date.parse(message.date);
  return Number.isNaN(time) ? 0 : time;
}

function recipientFor(context: DraftContext): { name: string; email: string } {
  const answered = context.replyingTo;
  const own = Boolean(answered?.labels?.includes("SENT"));
  if (answered && own && !context.recipientHeader?.trim()) {
    const first = buildReplyRecipients({ from: answered.from, to: answered.to }, answered.from)[0];
    const recipient = holdRecipientFromHeader(first ?? "");
    // A note to self leaves only his own address: no one to offer times to.
    if (first === answered.from) return { name: "", email: "" };
    return recipient;
  }
  return holdRecipientFromHeader(draftRecipientAddress(context));
}

export function buildConversation(context: DraftContext): Conversation {
  const answeredId = context.replyingTo?.id;
  const byId = new Map<string, FullMessage>();
  for (const message of [...(context.thread ?? []), ...(context.replyingTo ? [context.replyingTo] : [])]) {
    if (!byId.has(message.id)) byId.set(message.id, message);
  }

  const sorted = [...byId.values()]
    .filter((message) => !message.labels?.includes("DRAFT"))
    .map((message, index) => ({ message, index }))
    .sort((a, b) => timeOf(a.message) - timeOf(b.message) || a.index - b.index)
    .map(({ message }) => message);

  let kept: ConversationMessage[] = sorted.map((message) => {
    const answering = message.id === answeredId;
    return {
      id: message.id,
      from: message.from,
      to: message.to,
      cc: message.cc ?? "",
      date: message.date,
      mine: Boolean(message.labels?.includes("SENT")),
      answering,
      text: messageText(message).slice(0, answering ? MAX_REPLY_BODY_CHARS : MAX_THREAD_MESSAGE_CHARS),
    };
  });

  // The newest 24, the email being answered always among them.
  while (kept.length > MAX_THREAD_MESSAGES) {
    const oldest = kept.findIndex((message) => !message.answering);
    kept = kept.filter((_, index) => index !== oldest);
  }
  // Then shed the oldest until the total fits.
  const total = () => kept.reduce((sum, message) => sum + message.text.length, 0);
  while (total() > MAX_THREAD_TOTAL_CHARS) {
    const oldest = kept.findIndex((message) => !message.answering);
    if (oldest === -1) break;
    kept = kept.filter((_, index) => index !== oldest);
  }

  const newest = sorted[sorted.length - 1];
  const subject = context.replyingTo?.subject ?? newest?.subject ?? "";
  return {
    subject,
    threadId: context.replyingTo?.threadId ?? newest?.threadId,
    messages: kept,
    recipient: recipientFor(context),
    // Everything the AI is shown, so the later check allows what it was shown.
    allText: [...(subject.trim() ? [subject.trim()] : []), ...kept.map((message) => message.text)].join("\n\n"),
  };
}

const addressKey = (address: string) => extractEmail(address).trim().toLowerCase();

/**
 * Who the meeting is with when the read pass named someone: on an
 * introduction, the person introduced rather than the introducer who wrote
 * (I5). Only someone on the thread's From, To or Cc lines counts, and never
 * Arturo: the address Motion knows as his, or any he sent from on the thread,
 * as buildReplyRecipients sees him. null means the hold goes to the reply's
 * recipient, as before.
 */
export function meetingPerson(
  conversation: Conversation,
  named: { name: string; email: string } | null,
  ownEmail: string,
): { name: string; email: string } | null {
  const wanted = named ? addressKey(named.email) : "";
  if (!named || !wanted.includes("@")) return null;
  const own = [ownEmail, ...conversation.messages.filter((message) => message.mine).map((message) => message.from)];
  if (own.some((address) => addressKey(address) === wanted)) return null;

  const entries = conversation.messages
    .flatMap((message) => [message.from, ...splitAddressHeader(message.to), ...splitAddressHeader(message.cc)])
    .filter((entry) => addressKey(entry) === wanted);
  if (entries.length === 0) return null;
  // The name the headers give them, else the one the read pass gave, kept to what a name holds.
  const shown = entries.find((entry) => extractDisplayName(entry));
  const given = named.name.replace(/[^\p{L}\p{M}\s.'’-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return holdRecipientFromHeader(shown ?? formatAddress(extractEmail(entries[0]), given));
}

// The prompts' own fence tags, in any case or spacing, and a line that starts like a speaker line.
const FENCE_TAG = /<(\s*\/?\s*(?:conversation|his[\s_-]*notes|notes)\b[^<>]*)(>?)/gi;
const SPEAKER_LINE = /^([\s\u200B-\u200D\u2060\uFEFF>]*)\[\s*(arturo|them)\s*\]/gim;

/**
 * Text from an email, so it can't close or reopen the conversation block or
 * forge a speaker line (M2): a fence tag's brackets become ‹ ›, and a
 * speaker line's become ( ). The model still reads every word.
 */
function fenced(text: string): string {
  return text
    .replace(FENCE_TAG, (_tag, inside: string, close: string) => `‹${inside}${close ? "›" : ""}`)
    .replace(SPEAKER_LINE, (_line, lead: string, speaker: string) => `${lead}(${speaker})`);
}

/** A header value on one line, fenced. */
const field = (value: string) => fenced(value.replace(/[\r\n]+/g, " "));

export function renderConversation(conversation: Conversation): string {
  const subject = conversation.subject.trim();
  const blocks = conversation.messages
    .map((message) => {
      const head = `[${message.mine ? "Arturo" : "Them"}]${message.answering ? " (the email being answered)" : ""}`;
      const lines = [head, `From: ${field(message.from)}`, `To: ${field(message.to)}`];
      if (message.cc.trim()) lines.push(`Cc: ${field(message.cc)}`);
      lines.push(`Date: ${field(message.date)}`, "", fenced(message.text));
      return lines.join("\n");
    });
  return [...(subject ? [`Subject: ${field(subject)}`] : []), ...blocks].join("\n\n");
}
