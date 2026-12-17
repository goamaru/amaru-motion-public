"use client";

import { AlertCircle, ChevronDown, Clock3, Send } from "lucide-react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";

export interface EmailOutboxItem {
  id: string;
  subject: string;
  to: string;
  attachmentsCount: number;
  statusText: string;
  isFailed: boolean;
  isSending: boolean;
}

export function EmailOutboxStatus({ items, actionLoading, error, notice, onAction }: {
  items: EmailOutboxItem[];
  actionLoading: string | null;
  error?: string | null;
  /** What became of an email that left Outbox, such as a cancelled reply kept
   * as a draft — said here when its conversation isn't the one open. */
  notice?: string | null;
  onAction: (id: string, action: "retry" | "send_now" | "cancel") => void;
}) {
  if (items.length === 0 && !error && !notice) return null;
  if (items.length === 0) {
    return <div className="email-outbox-status">
      {error && <span className="email-outbox-error email-outbox-action-error" role="alert">{error}</span>}
      {notice && <span className="email-outbox-notice" role="status">{notice}</span>}
    </div>;
  }
  const first = items[0];
  const failedCount = items.filter((item) => item.isFailed).length;
  const single = items.length === 1 ? first : null;
  const summary = failedCount > 0
    ? `${failedCount} send${failedCount === 1 ? "" : "s"} failed`
    : first?.statusText ?? "Outbox";

  return <div className="email-outbox-status">
    <Popover>
      <PopoverTrigger className="email-outbox-trigger" aria-label={`Outbox: ${summary}`}>
        {failedCount || error ? <AlertCircle size={14} /> : first?.isSending ? <Send size={14} /> : <Clock3 size={14} />}
        <span className="email-outbox-summary">{summary}</span>
        {items.length > 1 && <span className="email-outbox-count">{items.length}</span>}
        <ChevronDown size={12} />
      </PopoverTrigger>
      <PopoverContent className="email-outbox-popover" align="start" sideOffset={8}>
        <PopoverTitle>Outbox · {items.length}</PopoverTitle>
        <div className="email-outbox-items">
          {items.map((item) => <div className="email-outbox-item" key={item.id}>
            <strong>{item.subject || "(No subject)"}</strong>
            <span>To: {item.to}</span>
            {item.attachmentsCount > 0 && <span>{item.attachmentsCount} attachment{item.attachmentsCount === 1 ? "" : "s"}</span>}
            <span className={item.isFailed ? "email-outbox-error" : undefined}>{item.statusText}</span>
            <div className="email-outbox-actions">
              {item.isFailed && <button type="button" className="act-btn" disabled={Boolean(actionLoading)} onClick={() => onAction(item.id, "retry")}>
                {actionLoading === `retry:${item.id}` ? "Working…" : "Retry now"}
              </button>}
              {!item.isSending && !item.isFailed && <button type="button" className="act-btn" disabled={Boolean(actionLoading)} onClick={() => onAction(item.id, "send_now")}>
                {actionLoading === `send_now:${item.id}` ? "Working…" : "Send now"}
              </button>}
              {!item.isSending && <button type="button" className="act-btn" disabled={Boolean(actionLoading)} onClick={() => onAction(item.id, "cancel")}>
                {actionLoading === `cancel:${item.id}` ? "Canceling…" : "Cancel"}
              </button>}
            </div>
          </div>)}
        </div>
      </PopoverContent>
    </Popover>
    {single && !single.isSending && <button type="button" className="email-outbox-cancel" disabled={Boolean(actionLoading)}
      aria-label={`Cancel scheduled email: ${single.subject || "(No subject)"}`} onClick={() => onAction(single.id, "cancel")}>
      {actionLoading === `cancel:${single.id}` ? "Canceling…" : "Cancel"}
    </button>}
    {error && <span className="email-outbox-error email-outbox-action-error" role="alert">{error}</span>}
    {notice && <span className="email-outbox-notice" role="status">{notice}</span>}
  </div>;
}
