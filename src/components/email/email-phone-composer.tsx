"use client";

import { useState, type ReactNode } from "react";
import { CalendarClock, FileEdit, MoreVertical, Paperclip, Send, Sparkle, Trash2, Type, X } from "lucide-react";
import { EmailRichTextEditor } from "@/components/email-rich-text-editor";
import { RecipientInput } from "@/components/recipient-input";
import { EmailPhoneSheet } from "./email-phone-sheets";

export interface EmailPhoneComposerProps {
  /** "Reply", "Reply all", "Forward", "New message" or "Edit draft". */
  title: string;
  from: string;
  to: string;
  onToChange: (value: string) => void;
  cc: string;
  onCcChange: (value: string) => void;
  bcc: string;
  onBccChange: (value: string) => void;
  showCopies: boolean;
  onShowCopies: () => void;
  subject: string;
  onSubjectChange: (value: string) => void;
  body: string;
  onBodyChange: (html: string) => void;
  bodyPlaceholder: string;
  formatOpen: boolean;
  onToggleFormat: () => void;
  /** AI is writing or a send is underway: the text holds still. */
  editorLocked: boolean;
  /** Attached files and the drafts' kept attachments, already drawn. */
  attachments: ReactNode;
  onAttach: () => void;
  attachDisabled: boolean;
  /** Write with AI, its rewrite options, Undo rewrite and its notes. */
  writingTools: ReactNode;
  onKitt: () => void;
  /** While the AI writes, KITT waits: leaving Email would stop the draft. */
  kittDisabled?: boolean;
  /** Send results, hold and template notices, AI errors. */
  status: ReactNode;
  draftState: "idle" | "saving" | "saved" | "error";
  sendLabel: string;
  canSend: boolean;
  onSend: () => void;
  onClose: () => void;
  onSaveDraft: () => void;
  saveDisabled: boolean;
  onDiscard: () => void;
  onAddMeetingTimes: () => void;
  meetingTimesDisabled: boolean;
  /** Templates and Send later, for New message. */
  extras?: ReactNode;
  /** Said under Send: the Outbox minute, or the scheduled time. */
  sendNote: string;
}

/** Writing an email on a phone: the whole screen for the words, Send in reach,
 * and Write with AI and KITT as two labelled, separate helpers. */
export function EmailPhoneComposer(props: EmailPhoneComposerProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const closeMoreAnd = (action: () => void) => () => {
    setMoreOpen(false);
    action();
  };
  const saveLabel =
    props.draftState === "saving" ? "Saving to Gmail…"
      : props.draftState === "saved" ? "Saved to Gmail"
        : props.draftState === "error" ? "Not saved"
          : "";

  return (
    <section className="email-phone-composer" aria-label={props.title}>
      <header className="email-phone-bar">
        <button type="button" className="email-phone-icon" aria-label="Close and save draft" onClick={props.onClose}>
          <X aria-hidden />
        </button>
        <div className="email-phone-composer-title">
          <h2>{props.title}</h2>
          {saveLabel && <span role="status">{saveLabel}</span>}
        </div>
        <button type="button" className="email-phone-icon" aria-label="Draft options" aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)}>
          <MoreVertical aria-hidden />
        </button>
        <button type="button" className="email-phone-send" onClick={props.onSend} disabled={!props.canSend}>
          {props.sendLabel}
          <Send aria-hidden />
        </button>
      </header>

      <div className="email-phone-compose-scroll">
        <div className="email-phone-compose-field is-from">
          <span>From</span>
          <span className="email-phone-compose-value">{props.from}</span>
        </div>
        <div className="email-phone-compose-field">
          <label htmlFor="email-phone-to">To</label>
          <RecipientInput id="email-phone-to" value={props.to} onChange={props.onToChange} placeholder="Name or email address" className="email-phone-recipients" />
          {!props.showCopies && <button type="button" className="email-phone-compose-copies" onClick={props.onShowCopies}>Cc / Bcc</button>}
        </div>
        {props.showCopies && (
          <>
            <div className="email-phone-compose-field">
              <label htmlFor="email-phone-cc">Cc</label>
              <RecipientInput id="email-phone-cc" value={props.cc} onChange={props.onCcChange} placeholder="Copy recipients" className="email-phone-recipients" />
            </div>
            <div className="email-phone-compose-field">
              <label htmlFor="email-phone-bcc">Bcc</label>
              <RecipientInput id="email-phone-bcc" value={props.bcc} onChange={props.onBccChange} placeholder="Hidden copy recipients" className="email-phone-recipients" />
            </div>
          </>
        )}
        <label className="sr-only" htmlFor="email-phone-subject">Subject</label>
        <input
          id="email-phone-subject"
          className="email-phone-compose-subject"
          value={props.subject}
          onChange={(event) => props.onSubjectChange(event.target.value)}
          placeholder="Subject"
        />
        <EmailRichTextEditor
          debounceMs={0}
          className="email-phone-compose-editor"
          value={props.body}
          onChange={props.onBodyChange}
          showToolbar={props.formatOpen}
          disabled={props.editorLocked}
          placeholder={props.bodyPlaceholder}
        />
        {props.attachments}
        {props.status}
        <p className="email-phone-compose-note">{props.sendNote}</p>
      </div>

      <footer className="email-phone-compose-tools">
        <button type="button" className="email-phone-icon" aria-label="Attach files" onClick={props.onAttach} disabled={props.attachDisabled}>
          <Paperclip aria-hidden />
        </button>
        <button type="button" className={`email-phone-icon${props.formatOpen ? " is-on" : ""}`} aria-label="Formatting" aria-pressed={props.formatOpen} onClick={props.onToggleFormat}>
          <Type aria-hidden />
        </button>
        {props.writingTools}
        <button type="button" className="email-phone-kitt is-compact" aria-label="Ask KITT about this email" onClick={props.onKitt} disabled={props.kittDisabled}>
          <Sparkle aria-hidden />
          KITT
        </button>
      </footer>

      <EmailPhoneSheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Draft options">
        <div className="email-phone-sheet-list">
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onSaveDraft)} disabled={props.saveDisabled}>
            <FileEdit aria-hidden /><span>Save draft</span>
          </button>
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onAddMeetingTimes)} disabled={props.meetingTimesDisabled}>
            <CalendarClock aria-hidden /><span>Add meeting times</span>
          </button>
          {props.extras}
          <button type="button" className="email-phone-sheet-action is-danger" onClick={closeMoreAnd(props.onDiscard)}>
            <Trash2 aria-hidden /><span>Discard draft</span>
          </button>
        </div>
      </EmailPhoneSheet>
    </section>
  );
}
