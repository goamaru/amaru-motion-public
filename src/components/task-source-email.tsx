"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDown, Mail } from "lucide-react";
import { EmailBody } from "@/components/email/email-body";
import { DraftStatus } from "@/components/email/draft-status";
import { MessageAttachmentList } from "@/components/email/message-attachment-list";
import { ThreadStack, type ThreadStackMessage } from "@/components/email/thread-stack";
import { extractDisplayName, extractEmail } from "@/lib/email-addresses";
import { cleanSnippet, formatToLine } from "@/lib/email-inbox-helpers";
import type { FullMessage } from "@/lib/google-gmail";

interface TaskSourceEmailProps {
  messageId: string | null;
  taskId?: string;
  label?: string;
  preview?: { subject: string; from: string; date: string };
}

function isFullMessage(value: unknown): value is FullMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Partial<FullMessage>;
  return [message.id, message.threadId, message.from, message.to, message.subject, message.body, message.date]
    .every((field) => typeof field === "string") && Array.isArray(message.attachments);
}

function dateLabel(date: string): string {
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

function stackMessage(message: FullMessage): ThreadStackMessage {
  const senderEmail = extractEmail(message.from);
  return {
    id: message.id,
    senderName: extractDisplayName(message.from) ?? senderEmail,
    senderEmail,
    isDraft: message.labels?.includes("DRAFT"),
    fromHeader: message.from,
    toHeader: message.to,
    ccHeader: message.cc,
    toLine: formatToLine(message.to, ""),
    time: dateLabel(message.date),
    snippet: cleanSnippet(message.snippet ?? ""),
    body: message.body,
    attachments: message.attachments,
  };
}

/** A live, read-only source. Task notes stay independent of the original mail. */
export function TaskSourceEmail(props: TaskSourceEmailProps) {
  // Switching tasks must clear both loaded mail and in-flight requests even if
  // a dialog reuses the same mounted component for its next task.
  return <TaskSourceEmailCard key={`${props.taskId ?? ""}:${props.messageId ?? ""}`} {...props} />;
}

function TaskSourceEmailCard({ messageId, label = "Original email", preview }: TaskSourceEmailProps) {
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState<FullMessage | null>(null);
  const [error, setError] = useState(false);
  const [conversation, setConversation] = useState<FullMessage[] | null>(null);
  const [conversationRequested, setConversationRequested] = useState(false);
  const [conversationAttempt, setConversationAttempt] = useState(0);
  const [conversationError, setConversationError] = useState(false);

  useEffect(() => {
    if (!expanded || !messageId || message) return;
    const abort = new AbortController();
    fetch(`/api/email/${encodeURIComponent(messageId)}`, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        const data: unknown = response.ok ? await response.json() : null;
        // source_ref identifies a message, never a thread or its newest reply.
        if (!isFullMessage(data) || data.id !== messageId) throw new Error("Original email unavailable");
        if (!abort.signal.aborted) setMessage(data);
      })
      .catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [expanded, messageId, message, attempt]);

  useEffect(() => {
    if (!expanded || !conversationRequested || !message || conversation) return;
    const abort = new AbortController();
    fetch(`/api/email/thread/${encodeURIComponent(message.threadId)}`, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        const data: unknown = response.ok ? await response.json() : null;
        if (!Array.isArray(data) || !data.every(isFullMessage)
          || data.some((item) => item.threadId !== message.threadId)) throw new Error("Conversation unavailable");
        // Preserve the exact original even when Gmail omits it from a later
        // conversation read (for example if its draft has since changed).
        const unique = new Map(data.map((item) => [item.id, item]));
        unique.set(message.id, message);
        const messages = [...unique.values()].sort((a, b) => {
          const delta = Date.parse(a.date) - Date.parse(b.date);
          return Number.isFinite(delta) ? delta : 0;
        });
        if (!abort.signal.aborted) setConversation(messages);
      })
      .catch(() => { if (!abort.signal.aborted) setConversationError(true); });
    return () => abort.abort();
  }, [expanded, conversationRequested, conversationAttempt, message, conversation]);

  return (
    <section className="task-source-email" aria-label={label}>
      <div className="task-source-email-heading">
        <span className="task-source-email-label"><Mail size={16} aria-hidden />{label}</span>
        {messageId && <button type="button" className="task-source-email-button" aria-expanded={expanded}
          aria-controls={contentId} onClick={() => {
            setError(false);
            setConversationError(false);
            setExpanded((value) => !value);
          }}>
          {expanded ? "Hide email" : "Show email"}
          <ChevronDown size={14} aria-hidden style={{ transform: expanded ? "rotate(180deg)" : undefined }} />
        </button>}
      </div>
      {!messageId ? <p className="task-source-email-note">This older task has no email link. Any saved email text is still in the task description.</p>
        : !expanded && (preview ? <div className="task-source-email-preview">
          <p>{preview.subject || "(No subject)"}</p>
          <p className="task-source-email-note">{preview.from}{preview.date ? ` · ${dateLabel(preview.date)}` : ""}</p>
        </div> : <p className="task-source-email-note">Read the full message, details, and attachments.</p>)}
      {expanded && <div id={contentId} className="task-source-email-content">
        {error ? <div role="alert" className="task-source-email-notice">
          <p>Couldn’t load the original email. It may be unavailable or your email connection may need reconnecting. Your task notes are still available.</p>
          <button type="button" className="task-source-email-button" onClick={() => { setError(false); setAttempt((n) => n + 1); }}>Try again</button>
        </div> : !message ? <p role="status" className="task-source-email-note">Loading original email…</p> : <>
          <h3 className="task-source-email-subject">{message.subject || "(No subject)"}</h3>
          {message.labels?.includes("DRAFT") && <DraftStatus />}
          <dl className="task-source-email-headers">
            <div><dt>From</dt><dd>{message.from || "Not provided"}</dd></div>
            <div><dt>To</dt><dd>{message.to || "Not provided"}</dd></div>
            {message.cc && <div><dt>Cc</dt><dd>{message.cc}</dd></div>}
            <div><dt>Date</dt><dd>{dateLabel(message.date) || "Not provided"}</dd></div>
          </dl>
          {conversation ? <>
            <p className="task-source-email-note">{conversation.length} message{conversation.length === 1 ? "" : "s"} · The original email is open below.</p>
            <ThreadStack key={message.id} messages={conversation.map(stackMessage)} initialExpandedMessageId={message.id}
              renderAttachments={(item) => <MessageAttachmentList messageId={item.id} attachments={item.attachments} body={item.body} />} />
          </> : <div className="task-source-email-body">
            {message.body ? <EmailBody body={message.body} messageId={message.id} attachments={message.attachments} />
              : <p className="task-source-email-note">This email has no message body.</p>}
            <MessageAttachmentList messageId={message.id} attachments={message.attachments} body={message.body} />
          </div>}
          {!conversation && message.threadId && <div className="task-source-email-conversation">
            {conversationError && <p role="alert" className="task-source-email-note">Couldn’t load the conversation. The original email is still shown above.</p>}
            <button type="button" className="task-source-email-button" disabled={conversationRequested && !conversationError}
              onClick={() => { setConversationRequested(true); setConversationError(false); setConversationAttempt((n) => n + 1); }}>
              {conversationError ? "Try conversation again" : conversationRequested ? "Loading conversation…" : "Show conversation"}
            </button>
          </div>}
        </>}
      </div>}
    </section>
  );
}
