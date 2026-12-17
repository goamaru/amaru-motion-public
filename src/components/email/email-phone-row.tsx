"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Check, Clock, FolderInput, Star, Trash2 } from "lucide-react";
import { getInitials } from "@/lib/email-inbox-helpers";
import { swipeCommitDistance, swipeIntent, swipeOffset, swipeOutcome } from "@/lib/swipe-gesture";
import type { EmailListPaneRow } from "./email-list-pane";

export interface EmailPhoneRowProps {
  row: EmailListPaneRow;
  /** Ticked for a bulk action. */
  selected: boolean;
  /** Something is ticked, so a tap anywhere on a row ticks it too. */
  selecting: boolean;
  /** This folder allows ticking (not Trash or Drafts). */
  selectable: boolean;
  /** A bulk action is running; rows hold still. */
  busy: boolean;
  onOpen: (id: string) => void;
  onToggleSelected: (id: string) => void;
  onToggleStar?: (id: string) => void;
  /** Resolves true once the conversation has gone to Trash. */
  onSwipeTrash?: (id: string) => Promise<boolean>;
  onSwipeMove?: (id: string) => void;
  /** Start loading the conversation as soon as a finger lands on it. */
  onWarm?: (id: string) => void;
  registerRowRef: (id: string, node: HTMLDivElement | null) => void;
}

/** Quiet avatar colours, picked from the name so a sender keeps theirs. */
function avatarTone(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 6;
}

/** One conversation in the phone inbox. The avatar ticks it, the star stars it,
 * anywhere else opens it; dragged left it goes to Trash, right it asks where to
 * move it. Swipes need a clear sideways drag, so scrolling never acts. */
export function EmailPhoneRow(props: EmailPhoneRowProps) {
  const { row } = props;
  const shellRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const drag = useRef<{ pointer: number; x: number; y: number; locked: boolean } | null>(null);
  // The click a finished drag leaves behind must not open the row.
  const ignoreClicksUntil = useRef(0);
  const [leaving, setLeaving] = useState(false);
  // A row Gmail took away unmounts; one still here after that shows again.
  const reappear = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(reappear.current), []);
  const canSwipe =
    Boolean(props.onSwipeTrash || props.onSwipeMove) && !props.selecting && !props.busy && !leaving;

  function paint(dx: number | null) {
    const shell = shellRef.current;
    const card = cardRef.current;
    if (!shell || !card) return;
    if (dx === null) {
      card.style.transform = "";
      shell.classList.remove("is-dragging");
      delete shell.dataset.direction;
      delete shell.dataset.ready;
      return;
    }
    const width = shell.clientWidth || 1;
    card.style.transform = `translateX(${swipeOffset(dx, width)}px)`;
    shell.dataset.direction = dx < 0 ? "left" : "right";
    if (Math.abs(dx) >= swipeCommitDistance(width)) shell.dataset.ready = "true";
    else delete shell.dataset.ready;
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    props.onWarm?.(row.id);
    if (!canSwipe || event.button !== 0 || !event.isPrimary) return;
    // A swipe can start on the avatar or star too. A stationary tap still
    // activates that button; the synthetic click after a drag is suppressed.
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, locked: false };
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const dx = event.clientX - current.x;
    if (!current.locked) {
      const intent = swipeIntent(dx, event.clientY - current.y);
      if (intent === "vertical") {
        drag.current = null;
        return;
      }
      if (intent === "undecided") return;
      current.locked = true;
      shellRef.current?.classList.add("is-dragging");
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Capture is a nicety: the drag still works without it.
      }
    }
    paint(dx);
  }

  async function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = null;
    if (!current.locked) return;
    ignoreClicksUntil.current = performance.now() + 450;
    // The final pointer position can arrive without one last pointermove.
    // Returning toward the start before lifting must cancel the action.
    const outcome = swipeOutcome(event.clientX - current.x, shellRef.current?.clientWidth ?? 0);
    if (outcome === "trash" && props.onSwipeTrash) {
      paint(null);
      setLeaving(true);
      // Gone from the list at once; back in its place if Gmail refuses.
      let trashed = false;
      try {
        trashed = await props.onSwipeTrash(row.id);
      } catch {
        // A rejected request must not leave the conversation visually gone.
      }
      if (!trashed) {
        setLeaving(false);
        paint(null);
        return;
      }
      if (shellRef.current) {
        reappear.current = window.setTimeout(() => {
          setLeaving(false);
          paint(null);
        }, 2500);
      }
      return;
    }
    paint(null);
    if (outcome === "move") props.onSwipeMove?.(row.id);
  }

  function cancelDrag() {
    if (drag.current?.locked) ignoreClicksUntil.current = performance.now() + 450;
    drag.current = null;
    paint(null);
  }

  const ticked = props.selected;
  const showStar = Boolean(props.onToggleStar) && !row.draft;
  const hasChips = row.draft || row.labelBadges.length > 0 || Boolean(row.snoozeRevisitLabel);

  return (
    <div
      ref={(node) => {
        shellRef.current = node;
        props.registerRowRef(row.id, node);
      }}
      className={`email-swipe${leaving ? " is-leaving" : ""}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => void handlePointerUp(event)}
      onPointerCancel={cancelDrag}
      // Only the row's own capture. A finger is first held by whatever it
      // landed on, and when the row takes it over, that loss bubbles up here.
      onLostPointerCapture={(event) => { if (event.target === event.currentTarget && drag.current) cancelDrag(); }}
      onClickCapture={(event) => {
        if (performance.now() < ignoreClicksUntil.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {canSwipe || leaving ? (
        <div className="email-swipe-under" aria-hidden>
          <span className="email-swipe-move"><FolderInput />Move to</span>
          <span className="email-swipe-trash"><Trash2 />Delete</span>
        </div>
      ) : null}
      <article
        ref={cardRef}
        className={`email-phone-row${row.unread ? " unread" : ""}${ticked ? " selected" : ""}`}
      >
        {props.selectable ? (
          <button
            type="button"
            className="email-phone-avatar"
            data-tone={avatarTone(row.name)}
            aria-pressed={ticked}
            aria-label={`${ticked ? "Deselect" : "Select"} ${row.subject}`}
            disabled={props.busy}
            onClick={() => props.onToggleSelected(row.id)}
          >
            {ticked ? <Check aria-hidden /> : <span aria-hidden>{getInitials(row.name) || "?"}</span>}
          </button>
        ) : (
          <span className="email-phone-avatar" data-tone={avatarTone(row.name)} aria-hidden>
            {getInitials(row.name) || "?"}
          </span>
        )}
        <button
          type="button"
          className="email-phone-open"
          aria-label={`${row.unread ? "Unread. " : ""}${row.draft ? "Draft. " : ""}${row.subject}, from ${row.name}, ${row.time}`}
          onClick={() => (props.selecting && props.selectable ? props.onToggleSelected(row.id) : props.onOpen(row.id))}
        >
          <span className="email-phone-top">
            <span className="email-phone-sender">{row.name}</span>
            <span className="email-phone-time">
              {row.time}
              {row.unread && <i className="email-phone-dot" />}
            </span>
          </span>
          <span className="email-phone-subject">{row.subject}</span>
          <span className="email-phone-snippet">{row.snippet}</span>
        </button>
        {showStar && (
          <button
            type="button"
            className="email-phone-star"
            aria-pressed={Boolean(row.starred)}
            aria-label={`${row.starred ? "Unstar" : "Star"} ${row.subject}`}
            disabled={props.busy}
            onClick={() => props.onToggleStar?.(row.id)}
          >
            <Star aria-hidden fill={row.starred ? "currentColor" : "none"} />
          </button>
        )}
        {hasChips && (
          <div className="email-phone-chips">
            {row.draft && <span className="email-phone-chip is-draft">Draft · Not sent</span>}
            {row.labelBadges.map((label) => (
              <span key={label} className="email-phone-chip" title={label}>{label}</span>
            ))}
            {row.snoozeRevisitLabel && (
              <span className="email-phone-chip is-reminder"><Clock aria-hidden />Revisit {row.snoozeRevisitLabel}</span>
            )}
          </div>
        )}
      </article>
    </div>
  );
}
