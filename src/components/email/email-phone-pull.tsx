"use client";

import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { RefreshCw } from "lucide-react";
import { PULL_REFRESH_PX, pullDistance, swipeIntent } from "@/lib/swipe-gesture";

/* However quickly Gmail answers, the spinner turns at least this long, so a
   pull always visibly does something. */
const MIN_SPIN_MS = 600;

export interface EmailPhonePullProps {
  /** The list's scrolling element. A pull starts only with it at its top. */
  list: RefObject<HTMLElement | null>;
  /** Gmail is being asked again, whatever asked it. */
  refreshing: boolean;
  /** The list is loading, or a bulk action is running: there is nothing to pull. */
  disabled: boolean;
  onRefresh: () => void;
}

/** Pull-to-refresh for the phone inbox, as in Gmail's own app. Dragged down
 * from the top of the list, a spinner comes down with the finger; let go past
 * the mark and Gmail is asked again, and the spinner turns until it answers.
 * A sideways drag is still a row's swipe, and a list scrolled down just scrolls. */
export function EmailPhonePull({ list, refreshing, disabled, onRefresh }: EmailPhonePullProps) {
  const discRef = useRef<HTMLSpanElement | null>(null);
  const [spinning, setSpinning] = useState(false);
  const spunAt = useRef(0);

  const canStart = useEffectEvent(() => !disabled && !spinning);
  const letGo = useEffectEvent((distance: number) => {
    if (distance < PULL_REFRESH_PX) return;
    spunAt.current = Date.now();
    setSpinning(true);
    // A refresh already on its way answers this pull too.
    if (!refreshing) onRefresh();
  });

  useEffect(() => {
    const node = list.current;
    if (!node) return;
    let pull: { id: number; x: number; y: number; pulling: boolean; distance: number } | null = null;
    // Drawn straight onto the spinner, as a swipe is drawn onto its row: the
    // finger moves faster than the list re-renders.
    const paint = (distance: number | null) => {
      const disc = discRef.current;
      if (!disc) return;
      if (distance === null) {
        disc.style.removeProperty("--pull");
        delete disc.dataset.dragging;
        delete disc.dataset.ready;
        return;
      }
      disc.style.setProperty("--pull", String(distance));
      disc.dataset.dragging = "true";
      if (distance >= PULL_REFRESH_PX) disc.dataset.ready = "true";
      else delete disc.dataset.ready;
    };
    const find = (touches: TouchList, id: number) =>
      Array.from(touches).find((touch) => touch.identifier === id);
    const stop = () => {
      pull = null;
      paint(null);
    };

    const onStart = (event: TouchEvent) => {
      // A second finger ends a pull; only one finger at the top starts one.
      stop();
      if (event.touches.length !== 1 || node.scrollTop > 0 || !canStart()) return;
      const touch = event.touches[0];
      pull = { id: touch.identifier, x: touch.clientX, y: touch.clientY, pulling: false, distance: 0 };
    };
    const onMove = (event: TouchEvent) => {
      if (!pull) return;
      const touch = find(event.touches, pull.id);
      if (!touch || event.touches.length > 1) {
        stop();
        return;
      }
      const dx = touch.clientX - pull.x;
      const dy = touch.clientY - pull.y;
      if (!pull.pulling) {
        const intent = swipeIntent(dx, dy);
        // Sideways is a row's swipe; up scrolls the list.
        if (intent === "horizontal" || (intent === "vertical" && dy < 0)) {
          pull = null;
          return;
        }
        // At the top there is nothing to scroll down to. Holding a downward
        // move back from the browser keeps the gesture ours to take.
        if (dy > 0 && Math.abs(dx) <= dy && event.cancelable) event.preventDefault();
        if (intent !== "vertical") return;
        pull.pulling = true;
      }
      if (event.cancelable) event.preventDefault();
      pull.distance = pullDistance(dy);
      paint(pull.distance);
    };
    const onEnd = (event: TouchEvent) => {
      if (!pull || !find(event.changedTouches, pull.id)) return;
      const { pulling, distance } = pull;
      stop();
      if (pulling) letGo(distance);
    };

    node.addEventListener("touchstart", onStart, { passive: true });
    node.addEventListener("touchmove", onMove, { passive: false });
    node.addEventListener("touchend", onEnd);
    node.addEventListener("touchcancel", stop);
    return () => {
      node.removeEventListener("touchstart", onStart);
      node.removeEventListener("touchmove", onMove);
      node.removeEventListener("touchend", onEnd);
      node.removeEventListener("touchcancel", stop);
      stop();
    };
  }, [list]);

  // Turning until Gmail has answered, and for a moment at least.
  useEffect(() => {
    if (!spinning || refreshing) return;
    const timer = window.setTimeout(
      () => setSpinning(false),
      Math.max(0, spunAt.current + MIN_SPIN_MS - Date.now())
    );
    return () => window.clearTimeout(timer);
  }, [spinning, refreshing]);

  return (
    <div className={`email-phone-pull${spinning ? " is-refreshing" : ""}`} aria-hidden>
      <div className="email-phone-pull-clip">
        <span ref={discRef} className="email-phone-pull-disc">
          <RefreshCw className={spinning ? "animate-spin" : undefined} />
        </span>
      </div>
    </div>
  );
}
