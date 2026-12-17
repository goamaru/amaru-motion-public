"use client";
import {CrmAddress} from "@/components/crm/CrmProvider";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, ChevronDown, Clock3, FileEdit, Paperclip } from "lucide-react";
import { DraftStatus } from "@/components/email/draft-status";
import { EmailBody } from "@/components/email/email-body";
import { MessageRecipientDetails } from "@/components/email/message-recipient-details";
import { getInitials } from "@/lib/email-inbox-helpers";
import {
  buildThreadStack,
  defaultExpandedIds,
  toggleExpanded,
} from "@/lib/email-thread-stack";
import {
  partitionMessageAttachments,
  type GmailMessageAttachment,
} from "@/lib/gmail-message-parts";

/** A thread message with its display strings already resolved by the caller. */
export interface ThreadStackMessage {
  id: string;
  senderName: string;
  senderEmail: string;
  /** Gmail DRAFT status, independent of whether this message has a draft ID. */
  isDraft?: boolean;
  /** A draft whose Gmail draft id is known, so it can be reopened for editing. */
  canEditDraft?: boolean;
  /** Raw Gmail header strings shown by the recipient disclosure. */
  fromHeader: string;
  toHeader: string;
  ccHeader?: string;
  /** "to me", "to Ashley, me" — the caller formats it. */
  toLine: string;
  time: string;
  snippet: string;
  body: string;
  attachments: GmailMessageAttachment[];
  /** A reply still in Outbox: its status (a live countdown) stands where the
   * time would be. */
  pending?: {
    tone: "waiting" | "sending" | "failed";
    status: ReactNode;
  };
}

export interface ThreadStackProps {
  /** Oldest first, as Gmail returns a thread. */
  messages: ThreadStackMessage[];
  /** Open a linked original message instead of the newest message on mount. */
  initialExpandedMessageId?: string;
  onLinkClick?: (href: string) => boolean | void;
  /** Reuses the reading pane's own attachment rendering, per message. */
  renderAttachments?: (message: ThreadStackMessage) => ReactNode;
  /** Keeps contextual actions (such as HubSpot) aligned with the message the
   * reader has just opened in this stacked conversation. */
  onMessageToggled?: (messageId: string, isExpanded: boolean) => void;
  /** Reopens an unsent draft for editing. */
  onEditDraft?: (messageId: string) => void;
  /** Controls beside a reply still in Outbox (Send now, Undo). Drawn on each
   * render, so they always act on the screen's current state. */
  renderPendingActions?: (message: ThreadStackMessage) => ReactNode;
}

/**
 * A thread read the way Gmail reads it: every message stacked oldest to
 * newest, the newest one open (or an explicitly linked original), the rest
 * collapsed to a line you can click.
 *
 * Expansion state is local and keyed to the mounted thread — give this
 * component `key={threadId}` so moving to another thread starts fresh with its
 * newest message open.
 */
export function ThreadStack({
  messages,
  initialExpandedMessageId,
  onLinkClick,
  renderAttachments,
  onMessageToggled,
  onEditDraft,
  renderPendingActions,
}: ThreadStackProps) {
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(
      initialExpandedMessageId && messages.some((message) => message.id === initialExpandedMessageId)
        ? [initialExpandedMessageId]
        : defaultExpandedIds(messages)
    )
  );
  const [showEarlier, setShowEarlier] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  /* A message that joins the open thread — a reply just sent, or one that
     arrives mid-read — opens as the newest does on arrival. Nothing the reader
     opened or closed changes. */
  const newest = messages[messages.length - 1];
  const newestId = newest?.id ?? null;
  const [arrivedId, setArrivedId] = useState(newestId);
  if (arrivedId !== newestId) {
    setArrivedId(newestId);
    if (newestId) setExpandedIds((current) => new Set(current).add(newestId));
  }
  // A reply just sent is scrolled to, so it is seen landing.
  const newestPendingId = newest?.pending ? newest.id : null;
  useEffect(() => {
    if (!newestPendingId) return;
    const row = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>(".thread-stack-message") ?? []
    ).find((element) => element.dataset.messageId === newestPendingId);
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [newestPendingId]);

  /* Opening a thread lands the reader on its newest message, as Gmail does —
     otherwise a long thread opens at its oldest mail and the conversation's
     live end is a scroll away. Runs once per mounted thread (the caller keys
     this component by threadId), never on expand/collapse. */
  useEffect(() => {
    const newest = containerRef.current?.querySelector(
      ".thread-stack-message.expanded"
    );
    // jsdom (and nothing else that matters) lacks scrollIntoView.
    if (newest && typeof newest.scrollIntoView === "function") {
      newest.scrollIntoView({ block: "start" });
    }
  }, []);

  const { rows, hiddenCount } = buildThreadStack(messages, expandedIds, {
    showEarlier,
  });

  /* Classifying scans each message's HTML for `cid:` references, so it is tied
     to the thread rather than to expansion state — otherwise every collapse
     would re-scan a newsletter-sized body for each message on screen. */
  const downloadableCounts = useMemo(
    () =>
      new Map(
        messages.map((message) => [
          message.id,
          partitionMessageAttachments(message.attachments, message.body)
            .downloadable.length,
        ])
      ),
    [messages]
  );

  return (
    <div className="thread-stack" ref={containerRef}>
      {rows.map(({ message, expanded }, index) => {
        /* Counts what the reader can actually download. Images the body draws
           itself are not files to open, but everything else is — including the
           attachments Gmail happens to give a Content-ID. */
        const attachmentCount = downloadableCounts.get(message.id) ?? 0;
        const attachmentLabel = `${attachmentCount} attachment${
          attachmentCount === 1 ? "" : "s"
        }`;

        // The fold sits wherever the run of rows skips messages, which is
        // always directly before the oldest message still on screen.
        const foldedHere =
          hiddenCount > 0 && index === 1 ? (
            <div className="thread-stack-fold">
              <button
                type="button"
                onClick={() => setShowEarlier(true)}
                className="thread-stack-fold-button"
              >
                {hiddenCount} earlier message{hiddenCount !== 1 ? "s" : ""}
              </button>
            </div>
          ) : null;

        return (
          <div key={message.id}>
            {foldedHere}
              <article
              data-message-id={message.id}
              className={`thread-stack-message${expanded ? " expanded" : ""}${message.isDraft ? " is-draft" : ""}${
                message.pending ? ` is-pending is-${message.pending.tone}` : ""
              }`}
            >
              <div className="thread-stack-row">
              <button
                type="button"
                onClick={() => {
                  const isExpanded = !expanded;
                  setExpandedIds((current) => toggleExpanded(current, message.id));
                  onMessageToggled?.(message.id, isExpanded);
                }}
                aria-expanded={expanded}
                className="thread-stack-trigger"
              >
                <span
                  aria-hidden
                  className="thread-stack-avatar"
                >
                  {getInitials(message.senderName || message.senderEmail)}
                </span>

                <span className="thread-stack-summary">
                  <span className="thread-stack-heading">
                    <span className="thread-stack-identity">
                      <span aria-hidden className="thread-stack-sender" style={{visibility:"hidden"}}>{message.senderName}</span>
                      {message.isDraft && <DraftStatus />}
                    </span>
                    <span className="thread-stack-meta">
                      {attachmentCount > 0 && (
                        <span
                          className="thread-stack-attachment"
                          aria-label={attachmentLabel}
                          title={attachmentLabel}
                        >
                          <Paperclip size={12} aria-hidden />
                          {attachmentLabel}
                        </span>
                      )}
                      {message.pending ? (
                        <span className="thread-stack-pending-status">
                          {message.pending.tone === "failed" ? (
                            <AlertCircle size={12} aria-hidden />
                          ) : (
                            <Clock3 size={12} aria-hidden />
                          )}
                          {message.pending.status}
                        </span>
                      ) : (
                        message.time
                      )}
                      <ChevronDown
                        size={12}
                        aria-hidden
                        style={{
                          transition: "transform .2s",
                          transform: expanded ? "rotate(180deg)" : undefined,
                        }}
                      />
                    </span>
                  </span>

                  {!expanded && (
                    <span className="thread-stack-preview">
                      {message.snippet}
                    </span>
                  )}
                </span>
              </button>
              <span className="thread-stack-crm-sender"><CrmAddress email={message.senderEmail} name={message.senderName}/></span>
              {/* Beside the row rather than inside it: the row is itself a
                  button, and a draft must be reachable while collapsed too. */}
              {message.isDraft && message.canEditDraft && onEditDraft && (
                <button
                  type="button"
                  className="act-btn email-draft-edit thread-stack-draft-edit"
                  onClick={() => onEditDraft(message.id)}
                >
                  <FileEdit aria-hidden />
                  Edit draft
                </button>
              )}
              {message.pending && renderPendingActions && (
                <span className="thread-stack-pending-actions">{renderPendingActions(message)}</span>
              )}
              </div>

              {expanded && (
                <>
                  <div className="thread-stack-recipient-line">
                    <MessageRecipientDetails
                      summary={message.toLine}
                      senderName={message.senderName}
                      senderEmail={message.senderEmail}
                      fromHeader={message.fromHeader}
                      toHeader={message.toHeader}
                      ccHeader={message.ccHeader}
                      time={message.time}
                    />
                  </div>
                  <div className="thread-stack-content">
                    <EmailBody
                      body={message.body}
                      messageId={message.id}
                      attachments={message.attachments}
                      onLinkClick={onLinkClick}
                    />
                    {renderAttachments?.(message)}
                  </div>
                </>
              )}
            </article>
          </div>
        );
      })}
    </div>
  );
}
