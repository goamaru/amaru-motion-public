import { useLayoutEffect, type RefObject } from "react";

// Space kept below the popover, and the least room it is ever given, so a very
// short window still gets a panel that scrolls rather than one with no height.
const GAP_PX = 12;
const MIN_ROOM_PX = 200;

/**
 * The mail toolbar sits well down the page and `.email-workspace-card` clips
 * whatever passes its bottom edge, so a toolbar popover has to be sized from
 * where it really opens. Publishes that room as `--pop-room`, which `.email-pop`
 * caps its height with.
 */
export function usePopoverRoom(ref: RefObject<HTMLElement | null>, open: boolean) {
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const popover = ref.current;
      if (!popover) return;
      const cardBottom = popover.closest(".email-workspace-card")?.getBoundingClientRect().bottom ?? Infinity;
      const room = Math.min(cardBottom, window.innerHeight) - popover.getBoundingClientRect().top - GAP_PX;
      popover.style.setProperty("--pop-room", `${Math.max(room, MIN_ROOM_PX)}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [ref, open]);
}
