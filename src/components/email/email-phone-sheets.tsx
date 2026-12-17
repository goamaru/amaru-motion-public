"use client";

import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, Clock3, Folder, Keyboard, PenLine, Search, X } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useNavigationHistory } from "@/lib/use-navigation-history";
import { useKeyboardViewport } from "@/lib/use-keyboard-viewport";

const sheetHistoryMode = (next: boolean, previous: boolean) => previous && !next ? "replace" : "push";

/** A phone bottom sheet: a title, a close button, and whatever it asks. Focus
 * stays inside it; Escape, the scrim and Close all leave without acting. */
export function EmailPhoneSheet(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  /** While true the sheet cannot be dismissed (a change is mid-flight). */
  locked?: boolean;
  className?: string;
  style?: CSSProperties;
  focusCloseButton?: boolean;
  hideDescription?: boolean;
  children: ReactNode;
}) {
  const historyId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useNavigationHistory(`email-sheet:${historyId}`, props.open, (next) => {
    // Forward must not reopen an obsolete picker, and Back cannot interrupt
    // a move whose outcome is still pending. Closing by any UI affordance is
    // synchronized by the same history scope once the parent updates open.
    if (next || props.locked) return false;
    props.onClose();
  }, { initialValue: false, priority: 20, mode: sheetHistoryMode });
  return (
    <Sheet open={props.open} onOpenChange={(open) => { if (!open && !props.locked) props.onClose(); }}>
      <SheetContent side="bottom" showCloseButton={false} initialFocus={props.focusCloseButton ? closeButtonRef : undefined} style={props.style} className={`email-phone-sheet${props.className ? ` ${props.className}` : ""}`}>
        <div className="email-phone-sheet-handle" aria-hidden />
        <div className="email-phone-sheet-head">
          <SheetTitle className="email-phone-sheet-title">{props.title}</SheetTitle>
          <button ref={closeButtonRef} type="button" className="email-phone-icon" aria-label="Close" onClick={props.onClose} disabled={props.locked}>
            <X aria-hidden />
          </button>
        </div>
        {props.description && <SheetDescription className={props.hideDescription ? "sr-only" : "email-phone-sheet-text"}>{props.description}</SheetDescription>}
        {props.children}
      </SheetContent>
    </Sheet>
  );
}

export interface PhoneMoveDestination {
  id: string;
  name: string;
}

/** Move to folder, from a right swipe or More. Nothing moves until a folder is
 * tapped; Cancel, Close, Escape and the scrim leave the email where it is. */
export function EmailPhoneMoveSheet(props: {
  open: boolean;
  subject: string;
  /** Where the conversation is now, e.g. "Inbox" or a label's name. */
  location: string;
  /** The destination it is already in, offered but not tappable. */
  currentId: string | null;
  destinations: PhoneMoveDestination[];
  recentDestinationIds?: string[];
  query: string;
  onQueryChange: (query: string) => void;
  pending: boolean;
  error: string | null;
  onMove: (destinationId: string) => void;
  onClose: () => void;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const searchId = useId();
  const [searchFocused, setSearchFocused] = useState(false);
  const viewport = useKeyboardViewport(props.open);
  const recent = props.query.trim() ? [] : [...new Set(props.recentDestinationIds ?? [])]
    .map((id) => props.destinations.find((destination) => destination.id === id && id !== props.currentId))
    .filter((destination): destination is PhoneMoveDestination => Boolean(destination))
    .slice(0, 3);

  function destinationRow(destination: PhoneMoveDestination) {
    const current = destination.id === props.currentId;
    const lastSlash = destination.name.lastIndexOf("/");
    const name = destination.name.slice(lastSlash + 1);
    const parent = lastSlash > 0 ? destination.name.slice(0, lastSlash) : "";
    return (
      <div role="listitem" key={destination.id}>
        <button type="button" className="email-phone-sheet-action" disabled={current || props.pending}
          aria-label={current ? `${destination.name}, current folder` : `Move to ${destination.name}`}
          onPointerDown={(event) => {
            // Keep the keyboard from closing and moving the row between a
            // finger going down and its click. Selection blurs it afterwards.
            if (document.activeElement === searchRef.current) event.preventDefault();
          }}
          onClick={() => {
            searchRef.current?.blur();
            props.onMove(destination.id);
          }}>
          <Folder aria-hidden />
          <span className="email-phone-move-folder-name">{name}{parent && <small>{parent}</small>}</span>
          {current ? <small>Current</small> : <ArrowUpRight className="email-phone-move-arrow" aria-hidden />}
        </button>
      </div>
    );
  }

  return (
    <EmailPhoneSheet open={props.open} onClose={props.onClose} title="Move to folder" description="Choose where to put this conversation." hideDescription focusCloseButton locked={props.pending}
      style={viewport.style} className={`email-phone-move${viewport.keyboardOpen ? " has-keyboard" : ""}`}>
      <details className="email-phone-move-subject" key={String(props.open)}>
        <summary><span>{props.subject}</span><ChevronDown aria-hidden /></summary>
      </details>
      {props.location && <p className="email-phone-move-where">Currently in {props.location}</p>}
      <form className="email-phone-move-search" role="search" aria-label="Search folders" onSubmit={(event) => {
        event.preventDefault();
        searchRef.current?.blur();
      }}>
        <label className="sr-only" htmlFor={searchId}>Search folders</label>
        <Search aria-hidden />
        <input
          ref={searchRef}
          id={searchId}
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="Search folders"
          value={props.query}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          onChange={(event) => props.onQueryChange(event.target.value)}
          disabled={props.pending}
        />
        {props.query && <button type="button" aria-label="Clear folder search" disabled={props.pending} onClick={() => {
          props.onQueryChange("");
          searchRef.current?.focus();
        }}><X aria-hidden /></button>}
      </form>
      <div className="email-phone-move-list" aria-busy={props.pending}>
        {props.destinations.length === 0 ? (
          <p className="email-phone-sheet-text">{props.query.trim() ? `No folders match “${props.query.trim()}”.` : "No folders are available."}</p>
        ) : (
          <>
            {recent.length > 0 && <section aria-label="Recent folders">
              <p className="email-phone-move-group"><Clock3 aria-hidden />Recent folders</p>
              <div role="list" aria-label="Recent folders">{recent.map(destinationRow)}</div>
            </section>}
            <section aria-label={props.query.trim() ? "Matching folders" : "All folders"}>
              <p className="email-phone-move-group" role="status">{props.query.trim() ? `${props.destinations.length} matching folder${props.destinations.length === 1 ? "" : "s"}` : "All folders"}</p>
              <div role="list" aria-label="Folders">{props.destinations.map(destinationRow)}</div>
            </section>
          </>
        )}
      </div>
      {props.error && <p role="alert" className="email-phone-sheet-error">{props.error}</p>}
      <div className="email-phone-move-footer">
        <button type="button" onClick={props.onClose} disabled={props.pending}>{props.pending ? "Moving…" : "Cancel"}</button>
        {(searchFocused || viewport.keyboardOpen) && <button type="button" className="email-phone-move-hide-keyboard" onClick={() => searchRef.current?.blur()}>
          <Keyboard aria-hidden />Hide keyboard
        </button>}
      </div>
    </EmailPhoneSheet>
  );
}

/** Draft reply with AI, from the reader. The AI drafts from this conversation,
 * steered by his words when he gives any. The draft opens in the editor for
 * review; nothing is sent. */
export function EmailPhoneAiSheet(props: {
  open: boolean;
  replyingTo: string;
  onDraft: (guidance: string) => void;
  onClose: () => void;
}) {
  const [guidance, setGuidance] = useState("");
  const close = () => {
    setGuidance("");
    props.onClose();
  };
  return (
    <EmailPhoneSheet
      open={props.open}
      onClose={close}
      title="Draft a reply"
      description={`Motion drafts a reply to ${props.replyingTo} from this conversation. You review and edit it before anything is sent.`}
    >
      <form onSubmit={(event) => {
        event.preventDefault();
        props.onDraft(guidance.trim());
        setGuidance("");
      }}>
        <label className="email-phone-label" htmlFor="email-phone-ai-guidance">Anything to include? <span>Optional</span></label>
        <textarea
          id="email-phone-ai-guidance"
          className="email-phone-field"
          rows={3}
          value={guidance}
          onChange={(event) => setGuidance(event.target.value)}
          placeholder="e.g. Thursday works; I’ll send the outline by Friday."
        />
        <button type="submit" className="email-phone-primary">
          <PenLine aria-hidden />
          Draft reply
        </button>
      </form>
    </EmailPhoneSheet>
  );
}
