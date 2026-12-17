"use client";

import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  FLICK_WINDOW_MS,
  releaseSpeed,
  swipeCommitDistance,
  swipeIntent,
  turnOffset,
  turnOutcome,
  type TurnDirection,
} from "@/lib/swipe-gesture";

/* An email the reader said it is opening shows long before this; if it never
   does, the one that was swiped away comes back. */
const LANDING_WAIT_MS = 1500;

export interface EmailPhonePagerProps {
  /** The open email. When it changes after a swipe, the new one slides in. */
  messageId: string;
  canOlder: boolean;
  canNewer: boolean;
  /** Opens the older or newer email: true once it is opening, false if it won't. */
  onTurn: (towards: TurnDirection) => Promise<boolean>;
  /** Start loading the email a swipe is heading for. */
  onWarm?: (towards: TurnDirection) => void;
  children: ReactNode;
}

interface Drag {
  pointer: number;
  x: number;
  y: number;
  locked: boolean;
  trail: Array<{ x: number; t: number }>;
  warmed: Set<TurnDirection>;
}

function settle(frame: HTMLElement, page: HTMLElement) {
  page.style.transform = "";
  delete frame.dataset.dragging;
  delete frame.dataset.direction;
  delete frame.dataset.ready;
}

function reducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** The phone reader's page, turned by a finger as in Gmail: swiped left the
 * older email comes in, swiped right the newer one. Only a clearly sideways
 * drag turns it, so reading down an email just scrolls; a short drag springs
 * back, and with no email that way the page only gives a little. A mouse
 * drag is left to select text. */
export function EmailPhonePager({ messageId, canOlder, canNewer, onTurn, onWarm, children }: EmailPhonePagerProps) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);
  // A swipe let go far enough, until the email it asked for is on screen.
  const turning = useRef<{ from: string; towards: TurnDirection } | null>(null);
  const landingTimer = useRef<number | undefined>(undefined);
  // The click a finished drag leaves behind must not press what it ended on.
  const ignoreClicksUntil = useRef(0);
  useEffect(() => () => window.clearTimeout(landingTimer.current), []);

  const canGo = (towards: TurnDirection) => (towards === "older" ? canOlder : canNewer);

  // Zoomed in, a sideways drag moves around the email instead.
  useEffect(() => {
    const viewport = window.visualViewport;
    const frame = frameRef.current;
    if (!viewport || !frame) return;
    const update = () => {
      if (viewport.scale > 1.01) frame.dataset.zoomed = "true";
      else delete frame.dataset.zoomed;
    };
    update();
    viewport.addEventListener("resize", update);
    return () => viewport.removeEventListener("resize", update);
  }, []);

  // The email a swipe opened takes the page's place at once, rather than
  // sliding back from where the last one left, and comes in from the side
  // the finger pulled it from.
  useLayoutEffect(() => {
    const turn = turning.current;
    const frame = frameRef.current;
    const page = pageRef.current;
    if (!turn || turn.from === messageId || !frame || !page) return;
    turning.current = null;
    window.clearTimeout(landingTimer.current);
    page.style.transition = "none";
    settle(frame, page);
    page.getBoundingClientRect();
    page.style.transition = "";
    if (reducedMotion() || typeof page.animate !== "function") return;
    page.animate(
      [
        { transform: `translateX(${turn.towards === "older" ? 24 : -24}%)`, opacity: 0 },
        { transform: "translateX(0)", opacity: 1 },
      ],
      { duration: 220, easing: "cubic-bezier(.2, .7, .3, 1)" }
    );
  }, [messageId]);

  // Drawn straight onto the page, as a swipe is drawn onto its row: the
  // finger moves faster than the reader re-renders.
  function paint(dx: number | null) {
    const frame = frameRef.current;
    const page = pageRef.current;
    if (!frame || !page) return;
    if (dx === null) {
      settle(frame, page);
      return;
    }
    const towards: TurnDirection = dx < 0 ? "older" : "newer";
    const open = canGo(towards);
    frame.dataset.dragging = "true";
    page.style.transform = `translateX(${turnOffset(dx, open)}px)`;
    // The way on is named only when there is an email there.
    if (open) frame.dataset.direction = towards;
    else delete frame.dataset.direction;
    if (open && Math.abs(dx) >= swipeCommitDistance(frame.clientWidth)) frame.dataset.ready = "true";
    else delete frame.dataset.ready;
  }

  function comeBack(turn: NonNullable<typeof turning.current>) {
    if (turning.current !== turn) return;
    turning.current = null;
    paint(null);
  }

  async function turnTo(towards: TurnDirection) {
    const turn = { from: messageId, towards };
    turning.current = turn;
    const frame = frameRef.current;
    const page = pageRef.current;
    if (frame && page) {
      // Let go, the page carries on out of the way.
      delete frame.dataset.dragging;
      frame.dataset.direction = towards;
      frame.dataset.ready = "true";
      page.style.transform = `translateX(${towards === "older" ? -100 : 100}%)`;
    }
    let opening = false;
    try {
      opening = await onTurn(towards);
    } catch {
      // A turn that fails must not leave the email out of sight.
    }
    // Already showing the email it opened.
    if (turning.current !== turn) return;
    if (opening) landingTimer.current = window.setTimeout(() => comeBack(turn), LANDING_WAIT_MS);
    else comeBack(turn);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    // A second finger is a pinch, not a swipe.
    if (!event.isPrimary) {
      cancelDrag();
      return;
    }
    if (event.pointerType === "mouse" || event.button !== 0 || turning.current) return;
    if ((window.visualViewport?.scale ?? 1) > 1.01) return;
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      locked: false,
      trail: [{ x: event.clientX, t: event.timeStamp }],
      warmed: new Set(),
    };
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const dx = event.clientX - current.x;
    current.trail = current.trail.filter((point) => event.timeStamp - point.t <= FLICK_WINDOW_MS);
    current.trail.push({ x: event.clientX, t: event.timeStamp });
    if (!current.locked) {
      const intent = swipeIntent(dx, event.clientY - current.y);
      if (intent === "vertical") {
        drag.current = null;
        return;
      }
      if (intent === "undecided") return;
      current.locked = true;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Capture is a nicety: the drag still works without it.
      }
    }
    const towards: TurnDirection = dx < 0 ? "older" : "newer";
    if (canGo(towards) && !current.warmed.has(towards)) {
      current.warmed.add(towards);
      onWarm?.(towards);
    }
    paint(dx);
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = null;
    if (!current.locked) return;
    ignoreClicksUntil.current = performance.now() + 450;
    // The final position can arrive without one last pointermove.
    // Coming back toward the start before lifting keeps this email.
    const dx = event.clientX - current.x;
    current.trail.push({ x: event.clientX, t: event.timeStamp });
    const towards = turnOutcome(dx, frameRef.current?.clientWidth ?? 0, releaseSpeed(current.trail));
    if (towards && canGo(towards)) void turnTo(towards);
    else paint(null);
  }

  function cancelDrag() {
    if (drag.current?.locked) ignoreClicksUntil.current = performance.now() + 450;
    drag.current = null;
    if (!turning.current) paint(null);
  }

  return (
    <div ref={frameRef} className="email-phone-pager">
      <div className="email-phone-pager-under" aria-hidden>
        <span className="email-phone-pager-newer"><span className="email-phone-pager-disc"><ChevronLeft /></span>Newer</span>
        <span className="email-phone-pager-older"><span className="email-phone-pager-disc"><ChevronRight /></span>Older</span>
      </div>
      <div
        ref={pageRef}
        className="email-phone-pager-page"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={cancelDrag}
        // Only the page's own capture. A finger is first held by whatever it
        // landed on, and when the page takes it over, that loss bubbles up here.
        onLostPointerCapture={(event) => { if (event.target === event.currentTarget && drag.current) cancelDrag(); }}
        onClickCapture={(event) => {
          if (performance.now() < ignoreClicksUntil.current) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
