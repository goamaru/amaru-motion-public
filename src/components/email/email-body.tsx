"use client";

import { useMemo, useState, type MouseEvent } from "react";
import {
  sanitizeEmailHtmlForDisplay,
  type EmailDisplayAttachment,
} from "@/lib/email-html";
import { splitQuotedHistory } from "@/lib/email-quote";

export interface EmailBodyProps {
  /** The raw message body — sender HTML or plain text. */
  body: string;
  messageId: string;
  attachments: EmailDisplayAttachment[];
  /** Return `false` after handling a link inside Motion (calendar invites and email addresses). */
  onLinkClick?: (href: string) => boolean | void;
}

/**
 * Sender HTML rendered inside Motion after a strict DOMPurify allowlist pass.
 *
 * The quoted history ("On … wrote:" and everything under it) starts collapsed
 * behind a ⋯ toggle, as Gmail renders it — in a long thread the trailing quote
 * repeats the entire conversation, and scrolling past it on every message is
 * most of what made threads feel unreadable. The split runs on the sanitized
 * output, so showing it again introduces nothing DOMPurify didn't approve.
 */
export function EmailBody({ body, messageId, attachments, onLinkClick }: EmailBodyProps) {
  const html = useMemo(
    () => sanitizeEmailHtmlForDisplay(body, { messageId, attachments }),
    [attachments, body, messageId]
  );
  const { main, quoted } = useMemo(() => splitQuotedHistory(html), [html]);
  // Keyed to the message: a different message reusing this mounted component
  // starts with its quote collapsed, without an effect to reset it.
  const [quoteState, setQuoteState] = useState<{ messageId: string; open: boolean }>({
    messageId,
    open: false,
  });
  const showQuoted = quoteState.messageId === messageId && quoteState.open;
  const toggleQuoted = () => setQuoteState({ messageId, open: !showQuoted });

  if (!html) return null;

  function handleClick(event: MouseEvent<HTMLDivElement>) {
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
    if (!anchor) return;
    if (onLinkClick?.(anchor.href) === false) event.preventDefault();
  }

  return (
    <div>
      <div
        className="read-html"
        onClick={handleClick}
        dangerouslySetInnerHTML={{ __html: main }}
      />
      {quoted && (
        <>
          <button
            type="button"
            className="read-quote-toggle"
            onClick={toggleQuoted}
            aria-expanded={showQuoted}
            title={showQuoted ? "Hide quoted text" : "Show quoted text"}
          >
            {showQuoted ? "Hide quoted text" : "⋯ Show quoted text"}
          </button>
          {showQuoted && (
            <div
              className="read-html read-quoted"
              onClick={handleClick}
              dangerouslySetInnerHTML={{ __html: quoted }}
            />
          )}
        </>
      )}
    </div>
  );
}
