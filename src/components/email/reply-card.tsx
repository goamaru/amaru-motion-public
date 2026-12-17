"use client";

import { useEffect, useRef } from "react";
import type React from "react";
import {
  AlertCircle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  FileEdit,
  Forward,
  Paperclip,
  ReplyAll,
  Trash2,
  Type,
  X,
} from "lucide-react";
import type { ReplyCardAiAction } from "@/lib/use-reply-card-ai";
import { EmailRichTextEditor } from "@/components/email-rich-text-editor";

export interface ReplyCardProps {
  /** Minimized: the card keeps its draft but stays out of view. */
  hidden?: boolean;
  /** Focus the editor when the reader opens the card, not when a saved draft
   * lands in it mid-read: keys meant for the page would type into the reply. */
  autoFocus?: boolean;
  /** Focus again when the card starts answering another message. */
  focusKey?: string;

  replyFirstName: string;
  /** Header controls; each shows only when the screen provides it. */
  onEditRecipients?: () => void;
  onMinimize?: () => void;
  /** Minimize works before the message being answered has loaded, or when it
   * couldn't: nothing is written yet, so nothing is lost. For a screen whose
   * only way back out of the card is Minimize. */
  minimizeWhileLoading?: boolean;
  onReplyAll?: () => void;
  canReplyAll?: boolean;
  onForward?: () => void;
  /** A screen's own header control, such as Today's "Open in Email". */
  headerExtra?: React.ReactNode;

  /** HTML, not plain text — the card composes with the same rich-text editor
   * the full composer uses, so Send must treat it as HTML. */
  replyDraft: string;
  onReplyDraftChange: (value: string) => void;
  /** True when the draft has no visible text. "Empty" is HTML-aware: an
   * untouched editor still returns `<p><br></p>`, so a `.trim()` on the raw
   * value would wrongly read as non-empty and enable Send on a blank reply. */
  replyDraftEmpty: boolean;
  /** Files attached directly to this reply. They stay in the card through
   * send and save rather than escalating to the full composer. */
  replyAttachments: File[];
  onRemoveReplyAttachment: (file: File) => void;
  /** Opens the system file chooser without replacing the card. */
  onAttachFiles: () => void;

  writingTools?: React.ReactNode;
  writingBusy?: boolean;
  /** The AI action writing into this card right now, if any. */
  aiAction?: ReplyCardAiAction | null;
  /** Holds the AI created with the reply now in the card. */
  replyHold?: { count: number; meetingTypeName: string; durationMinutes: number } | null;
  onUndoHolds?: () => void;
  undoingHolds?: boolean;
  /** Why the AI could not do everything asked (such as no holds), or its error. */
  replyAiNotice?: { tone: "warn" | "error"; message: string } | null;

  /** Gmail-style "Aa": the formatting controls live in the card but stay
   * collapsed until asked for, so reading stays calm. */
  formatOpen: boolean;
  onToggleFormat: () => void;
  /** Review meeting times and insert their offer into this reply. */
  onHolds: () => void;
  /** Saves the card's draft as a real Gmail draft. */
  onSaveDraft: () => void;
  savingDraft?: boolean;
  /** Returns true only after the draft and its holds have been discarded. */
  onDiscard: () => Promise<boolean>;
  onDiscarded?: () => void;
  onReplySend: () => void;
  replySending: boolean;
  /** Outcome of the last send or save. Never null-and-forgotten: a failed
   * send renders in the card. */
  replyResult: { ok: boolean; message: string } | null;
  /** The message being answered is not loaded yet. */
  contentActionsDisabled: boolean;
}

/** The reply box under an email: write, let the AI help, attach, add meeting
 * times, save a draft or send. The Email screen and the CRM's Today cards
 * share it, and each sends it through the same Outbox. */
export function ReplyCard(props: ReplyCardProps) {
  const replySendRef = useRef<HTMLButtonElement | null>(null);
  const replyCardRef = useRef<HTMLDivElement | null>(null);
  const { autoFocus, focusKey } = props;
  useEffect(() => {
    if (autoFocus) replyCardRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
  }, [autoFocus, focusKey]);
  // While the AI writes into the card, the card is its output: typing, sending,
  // or saving mid-stream would race the text arriving.
  const aiBusy = props.aiAction != null || Boolean(props.writingBusy);
  // And the AI must not start writing into a reply that is leaving the card,
  // or whose holds are mid-release.
  const inFlight =
    aiBusy ||
    props.replySending ||
    Boolean(props.savingDraft) ||
    Boolean(props.undoingHolds);
  const aiBlocked = props.contentActionsDisabled || inFlight;

  return (
        <div className="read-reply" hidden={props.hidden}>
          <div className="read-reply-label">
            <span>Reply to <strong>{props.replyFirstName}</strong></span>
            <div className="email-reply-options">
              {props.onEditRecipients && <button type="button" onClick={props.onEditRecipients} disabled={aiBlocked}>Edit recipients</button>}
              {props.onMinimize && <button type="button" aria-label="Minimize reply" title="Minimize reply, keeping your draft" disabled={props.minimizeWhileLoading ? inFlight : aiBlocked} onClick={props.onMinimize}><ChevronDown size={16} />Minimize</button>}
              {props.canReplyAll && props.onReplyAll && <button type="button" title="Reply to everyone on this email" onClick={props.onReplyAll} disabled={aiBlocked}><ReplyAll size={15} /> Reply all</button>}
              {props.onForward && <button type="button" onClick={props.onForward} disabled={aiBlocked}><Forward size={14} /> Forward</button>}
              {props.headerExtra}
            </div>
          </div>

          <div className="read-reply-card" ref={replyCardRef}>
            <EmailRichTextEditor
              value={props.replyDraft}
              onChange={props.onReplyDraftChange}
              placeholder="Write your reply, or choose Write with AI to draft it for you…"
              showToolbar={props.formatOpen}
              disabled={props.contentActionsDisabled || props.replySending || aiBusy}
              className="read-reply-editor"
              editorClassName="read-reply-editor-body min-h-[100px] px-0 py-1 text-[14px] leading-[1.7]"
              onTabForward={() =>
                window.setTimeout(() => replySendRef.current?.focus(), 0)
              }
            />

            {props.replyAttachments.length > 0 && (
              <div className="read-reply-attachments" aria-label="Attached files">
                {props.replyAttachments.map((file) => (
                  <div
                    key={`${file.name}:${file.size}:${file.lastModified}`}
                    className="read-reply-attachment"
                  >
                    <Paperclip size={14} aria-hidden />
                    <span className="read-reply-attachment-name">{file.name}</span>
                    <span className="read-reply-attachment-size">
                      {file.size >= 1024 * 1024
                        ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
                        : `${Math.ceil(file.size / 1024)} KB`}
                    </span>
                    <button
                      type="button"
                      className="read-reply-attachment-remove"
                      onClick={() => props.onRemoveReplyAttachment(file)}
                      aria-label={`Remove ${file.name}`}
                      disabled={props.replySending || props.savingDraft}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="read-reply-actions">
              <div className="read-reply-ghosts">
                {props.writingTools}
                <button type="button" className="read-reply-ghost" onClick={props.onHolds} disabled={aiBlocked || Boolean(props.replyHold)}>
                  <CalendarClock size={15} /> Add meeting times
                </button>
                <button
                  type="button"
                  className={`read-reply-ghost${props.formatOpen ? " on" : ""}`}
                  title="Formatting"
                  aria-label="Formatting"
                  aria-pressed={props.formatOpen}
                  onClick={props.onToggleFormat}
                  disabled={props.contentActionsDisabled}
                >
                  <Type size={16} />
                </button>
                <button
                  type="button"
                  className="read-reply-ghost"
                  title="Attach files"
                  aria-label="Attach files"
                  onClick={props.onAttachFiles}
                  disabled={
                    props.contentActionsDisabled ||
                    props.replySending ||
                    props.savingDraft ||
                    aiBusy
                  }
                >
                  <Paperclip size={16} />
                </button>
                <button
                  type="button"
                  className="read-reply-ghost"
                  title="Save this reply as a draft"
                  aria-label="Save this reply as a draft"
                  onClick={props.onSaveDraft}
                  disabled={
                    props.contentActionsDisabled ||
                    props.replySending ||
                    props.savingDraft ||
                    props.replyDraftEmpty ||
                    aiBusy ||
                    props.undoingHolds
                  }
                >
                  <FileEdit size={15} /><span>{props.savingDraft ? "Saving…" : "Save draft"}</span>
                </button>
                <button
                  type="button"
                  className="read-reply-ghost"
                  title="Discard this reply"
                  aria-label="Discard this reply"
                  onClick={async () => {
                    if (await props.onDiscard()) props.onDiscarded?.();
                  }}
                  disabled={
                    props.contentActionsDisabled ||
                    props.replySending ||
                    props.savingDraft ||
                    aiBusy ||
                    props.undoingHolds
                  }
                >
                  <Trash2 size={15} /><span>Discard</span>
                </button>
              </div>

              <button
                ref={replySendRef}
                type="button"
                className="read-reply-send"
                title="Tab from the reply, then press Enter to send"
                onClick={props.onReplySend}
                disabled={
                  props.contentActionsDisabled ||
                  props.replySending ||
                  props.savingDraft ||
                  props.replyDraftEmpty ||
                  aiBusy ||
                  props.undoingHolds
                }
              >
                {props.replySending ? "Sending…" : "Send"}
                <ArrowRight size={15} />
              </button>
            </div>
          </div>

          {props.replyHold && (
            <div className="read-reply-holds" aria-live="polite">
              <CalendarClock size={14} aria-hidden />
              <span>
                <strong>{props.replyHold.count} calendar holds created</strong>{" "}
                {props.replyHold.meetingTypeName} · {props.replyHold.durationMinutes} minutes.
                They release when one is accepted or after the final option passes.
              </span>
              <button
                type="button"
                className="read-reply-holds-undo"
                onClick={props.onUndoHolds}
                disabled={props.undoingHolds || aiBusy}
              >
                {props.undoingHolds ? "Releasing…" : "Undo holds"}
              </button>
            </div>
          )}

          {props.replyAiNotice && (
            <div
              className={`read-reply-result ${props.replyAiNotice.tone === "error" ? "err" : "warn"}`}
              role="status"
            >
              <AlertCircle size={14} />
              {props.replyAiNotice.message}
            </div>
          )}

          {/* Send outcomes surface here rather than vanishing — a quick reply that
              failed must say so (repo rule: nothing fails silently). */}
          {props.replyResult && (
            <div className={`read-reply-result${props.replyResult.ok ? " ok" : " err"}`} role="status">
              {props.replyResult.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
              {props.replyResult.message}
            </div>
          )}
        </div>
  );
}
