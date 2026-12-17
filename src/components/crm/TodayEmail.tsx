"use client";
import { useEffect, useState } from "react";
import type { FullMessage, InboxMessage } from "@/lib/google-gmail";
import {
  ThreadStack,
  type ThreadStackMessage,
} from "@/components/email/thread-stack";
import { MessageAttachmentList } from "@/components/email/message-attachment-list";
import { extractDisplayName, extractEmail } from "@/lib/email-addresses";
import { cleanSnippet, formatToLine } from "@/lib/email-inbox-helpers";
import { AUTO_REPLY_SUBJECT } from "@/lib/crm/auto-replies";
import { ResourceError } from "./CrmProvider";

/* The email itself is read live from Gmail through Motion's existing thread
   route, the same one the Email screen uses. Nothing here is stored in CRM
   tables, and nothing here sends or changes a follow-up. */

const isDraft = (message: InboxMessage) =>
  Boolean(message.labels?.includes("DRAFT"));
const isSent = (message: InboxMessage) =>
  Boolean(message.labels?.includes("SENT"));
/** Your own out-of-office or other automatic reply, by its subject: it is
 * not a reply, so a card never shows it as the newest message. */
const isOwnAutoReply = (message: InboxMessage) =>
  isSent(message) && AUTO_REPLY_SUBJECT.test(message.subject);

/** Gmail marks what you sent with SENT, so its From is your address (or the
 * alias you sent as). An inbound-only thread has none; recipients are then
 * named in full, which `formatToLine` documents as the safe fallback. */
export function myAddress(messages: InboxMessage[]): string {
  const sent = messages.find((message) => isSent(message) && !isDraft(message));
  return sent ? extractEmail(sent.from) : "";
}

export function senderName(from: string): string {
  return extractDisplayName(from) ?? extractEmail(from).split("@")[0];
}

/** "Oct 1, 10:00 AM" on New York's clock, where the CRM keeps its calendar. */
function newYorkTime(date: string): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed
    .toLocaleString("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    })
    .replace(/ /g, " ");
}

/** Messages as ThreadStack draws them, oldest first. Unsent drafts stay out:
 * the card shows what was sent and received, and Reply opens the draft. */
export function toThreadStackMessages(
  messages: FullMessage[],
): ThreadStackMessage[] {
  const self = myAddress(messages);
  return messages
    .filter((message) => !isDraft(message))
    .map((message) => ({
      id: message.id,
      senderName: senderName(message.from),
      senderEmail: extractEmail(message.from),
      fromHeader: message.from,
      toHeader: message.to,
      ccHeader: message.cc,
      toLine: formatToLine(message.to, self),
      time: newYorkTime(message.date),
      snippet: cleanSnippet(message.snippet),
      body: message.body,
      attachments: message.attachments,
    }));
}

/** The newest sent or received message's opening words, and whether a reply
 * waits as a draft in the conversation. Your own automatic reply doesn't
 * count. The thread route returns messages oldest first. */
export function latestPreview(
  messages: InboxMessage[],
): { text: string; fromMe: boolean; hasDraft: boolean } | null {
  const latest = messages
    .filter((message) => !isDraft(message) && !isOwnAutoReply(message))
    .at(-1);
  if (!latest) return null;
  const text = cleanSnippet(latest.snippet);
  return text
    ? { text, fromMe: isSent(latest), hasDraft: messages.some(isDraft) }
    : null;
}

function threadPath(threadId: string) {
  return `/api/email/thread/${encodeURIComponent(threadId)}`;
}

/* Show email and the reply box read the same conversation. One Gmail read
   serves both, kept until a new message lands; a failed read is forgotten so
   Try again asks Gmail again. */
const MAX_REMEMBERED_THREADS = 20;
const rememberedThreads = new Map<string, Promise<FullMessage[]>>();
/** Forget every remembered conversation: after a send, and between tests. */
export function forgetLoadedThreads() {
  rememberedThreads.clear();
}
/** Forget one conversation's remembered reads, whatever its last message:
 * once its draft goes to Email, which may change it, the next Reply reads
 * Gmail afresh. */
export function forgetLoadedThread(threadId: string) {
  for (const key of [...rememberedThreads.keys()])
    if (key.startsWith(`${threadId}\n`)) rememberedThreads.delete(key);
}
export function loadFullThread(
  threadId: string,
  lastMessageAt?: string | null,
): Promise<FullMessage[]> {
  const key = `${threadId}\n${lastMessageAt ?? ""}`;
  let thread = rememberedThreads.get(key);
  if (!thread) {
    thread = fetch(threadPath(threadId), { cache: "no-store" }).then(
      async (response) => {
        const data: unknown = response.ok ? await response.json() : null;
        if (!Array.isArray(data)) throw new Error("Thread unavailable");
        return data as FullMessage[];
      },
    );
    rememberedThreads.set(key, thread);
    thread.catch(() => {
      if (rememberedThreads.get(key) === thread) rememberedThreads.delete(key);
    });
    if (rememberedThreads.size > MAX_REMEMBERED_THREADS)
      rememberedThreads.delete(rememberedThreads.keys().next().value!);
  }
  return thread;
}

/* Previews share Motion's Gmail allowance with the Email screen. A full Today
   screen can hold ~40 email cards, and a burst that makes Gmail push back
   locks Gmail reads for a minute or more (see src/lib/gmail-quota.ts). So
   previews go two at a time, wait out any pause Gmail asks for, and are
   remembered for the session per conversation and last message. */
export type Preview = NonNullable<ReturnType<typeof latestPreview>>;
const MAX_PREVIEW_REQUESTS = 2;
const MAX_REMEMBERED_PREVIEWS = 200;
const rememberedPreviews = new Map<string, Preview>();
const previewQueue: Array<() => void> = [];
let previewsInFlight = 0;
let previewsPausedUntil = 0;

async function inPreviewTurn<T>(task: () => Promise<T>): Promise<T> {
  if (previewsInFlight >= MAX_PREVIEW_REQUESTS)
    await new Promise<void>((resolve) => previewQueue.push(resolve));
  else previewsInFlight++;
  try {
    return await task();
  } finally {
    const next = previewQueue.shift();
    if (next) next();
    else previewsInFlight--;
  }
}

async function loadPreview(
  threadId: string,
  lastMessageAt: string | null,
  signal: AbortSignal,
): Promise<Preview | null> {
  const key = `${threadId}\n${lastMessageAt ?? ""}`;
  const remembered = rememberedPreviews.get(key);
  if (remembered) return remembered;
  return inPreviewTurn(async () => {
    if (signal.aborted || Date.now() < previewsPausedUntil) return null;
    const response = await fetch(`${threadPath(threadId)}?view=summary`, {
      cache: "no-store",
      signal,
    });
    if (response.status === 429) {
      const body = (await response.json().catch(() => null)) as {
        retryAfterSeconds?: unknown;
      } | null;
      const seconds = Number(body?.retryAfterSeconds);
      previewsPausedUntil =
        Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
      return null;
    }
    if (!response.ok) return null;
    const data: unknown = await response.json();
    const preview = Array.isArray(data) ? latestPreview(data) : null;
    if (preview) {
      rememberedPreviews.set(key, preview);
      if (rememberedPreviews.size > MAX_REMEMBERED_PREVIEWS)
        rememberedPreviews.delete(rememberedPreviews.keys().next().value!);
    }
    return preview;
  });
}

/** A card's view of its newest message: their words, and whether a draft
 * waits. It asks Gmail again only when the conversation's last message
 * changes, and stays null when Gmail can't answer (or there is no thread):
 * the card still says who and what without it. */
export function useThreadPreview(
  threadId: string | null,
  lastMessageAt: string | null,
): Preview | null {
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (!threadId) return;
    const abort = new AbortController();
    loadPreview(threadId, lastMessageAt, abort.signal)
      .catch(() => null)
      .then((next) => {
        if (!abort.signal.aborted) setPreview(next);
      });
    return () => abort.abort();
  }, [threadId, lastMessageAt]);
  return threadId ? preview : null;
}

/** The whole conversation, read the way the Email screen reads it: newest
 * message open, earlier ones folded. */
export function TodayEmailThread({
  threadId,
  lastMessageAt,
  id,
}: {
  threadId: string;
  lastMessageAt?: string | null;
  id?: string;
}) {
  const [attempt, setAttempt] = useState(0),
    [state, setState] = useState<{
      messages?: ThreadStackMessage[];
      failed?: boolean;
    }>({});
  useEffect(() => {
    let current = true;
    loadFullThread(threadId, lastMessageAt)
      .then((data) => {
        if (current) setState({ messages: toThreadStackMessages(data) });
      })
      .catch(() => {
        if (current) setState({ failed: true });
      });
    return () => {
      current = false;
    };
  }, [threadId, lastMessageAt, attempt]);
  return (
    <div id={id} className="crm-email-thread">
      {state.failed ? (
        <div className="crm-email-thread-error">
          <ResourceError message="Couldn't load this email right now. Try again, or open it in Email." />
          <button
            className="crm-ink-link"
            onClick={() => {
              setState({});
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : !state.messages ? (
        <p className="crm-muted">Loading email…</p>
      ) : state.messages.length === 0 ? (
        <p className="crm-muted">
          Nothing has been sent or received in this conversation yet.
        </p>
      ) : (
        <ThreadStack
          key={threadId}
          messages={state.messages}
          renderAttachments={(message) => (
            <MessageAttachmentList
              messageId={message.id}
              attachments={message.attachments}
              body={message.body}
            />
          )}
        />
      )}
    </div>
  );
}
