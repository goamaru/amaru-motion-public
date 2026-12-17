"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import { GripVertical, Lock, MoreVertical } from "lucide-react";
import { fitsInMenu, slotIndexAt, type EmailActionPlace, type EmailActionSlot } from "@/lib/use-email-toolbar-order";
import { cn } from "@/lib/utils";

export interface ToolbarArrangeButton {
  slot: EmailActionSlot;
  /** The button's own name, so arranging it and using it read the same. */
  label: string;
  /** What the button shows: its icon, and its words when it has any. */
  face: React.ReactNode;
  /** Its colour, when it has one (Tasks is red, HubSpot orange). */
  color?: string;
}

const PLACE_NAMES: Record<EmailActionPlace, string> = { toolbar: "on the toolbar", menu: "in the More menu" };

/** The reading toolbar while it's being arranged. Each button turns into a
 *  chip that drags, or moves with the arrow keys, and does nothing else until
 *  Lock order. The More menu's items are chips in a row of their own, and a
 *  chip moves between the two rows. Every move is saved as it happens. */
export function ToolbarArrange({
  buttons,
  menuButtons,
  onMoveSlot,
  onReset,
  onLock,
}: {
  buttons: ToolbarArrangeButton[];
  menuButtons: ToolbarArrangeButton[];
  onMoveSlot: (slot: EmailActionSlot, visible: EmailActionSlot[], toIndex: number, place: EmailActionPlace) => void;
  onReset: () => void;
  onLock: () => void;
}) {
  const hintId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [lifted, setLifted] = useState<EmailActionSlot | null>(null);
  const [keyMove, setKeyMove] = useState<{ slot: EmailActionSlot; spoken: string } | null>(null);
  const visible: Record<EmailActionPlace, EmailActionSlot[]> = {
    toolbar: buttons.map((button) => button.slot),
    menu: menuButtons.map((button) => button.slot),
  };

  // Arranging starts from a menu that's now gone; the keyboard lands on the
  // first chip instead of the page.
  useEffect(() => {
    rowRef.current?.querySelector<HTMLElement>("[data-slot]")?.focus();
  }, []);

  // The rows are redrawn in their new order after every move; a chip moved
  // with the keyboard keeps the focus, in whichever row, so it can keep moving.
  useLayoutEffect(() => {
    if (!keyMove) return;
    const chip = `[data-slot="${keyMove.slot}"]`;
    (rowRef.current?.querySelector<HTMLElement>(chip) ?? menuRef.current?.querySelector<HTMLElement>(chip))?.focus();
  }, [keyMove]);

  /** The row nearer a pointer `y` px down, or the chip's own when it's as
   *  near both, read as they're drawn now. An empty row is its own box. */
  function rowAt(y: number, slot: EmailActionSlot): EmailActionPlace {
    const away = (row: HTMLElement | null) => {
      if (!row) return Infinity;
      const chips = Array.from(row.querySelectorAll<HTMLElement>(":scope > [data-slot]"));
      const boxes = (chips.length ? chips : [row]).map((box) => box.getBoundingClientRect());
      return Math.max(Math.min(...boxes.map((box) => box.top)) - y, y - Math.max(...boxes.map((box) => box.bottom)), 0);
    };
    const toolbar = away(rowRef.current);
    const menu = away(menuRef.current);
    if (toolbar === menu) return menuRef.current?.querySelector(`[data-slot="${slot}"]`) ? "menu" : "toolbar";
    return menu < toolbar ? "menu" : "toolbar";
  }

  function startDrag(event: React.PointerEvent, slot: EmailActionSlot) {
    if (event.button !== 0) return;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    function follow(move: PointerEvent) {
      if (move.pointerId !== pointerId) return;
      // Arranging ended mid-drag (Escape, or the email closed): the drag
      // ends with it and moves nothing.
      if (!rowRef.current) return end(move);
      if (!dragging) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < 4) return;
        dragging = true;
        document.body.style.userSelect = "none";
        setLifted(slot);
      }
      // Read the rows as they're drawn now, not as they were when the drag
      // began. A button that can't be in the menu keeps to the toolbar.
      const place = fitsInMenu(slot) ? rowAt(move.clientY, slot) : "toolbar";
      const row = place === "menu" ? menuRef.current : rowRef.current;
      const chips = Array.from(row?.querySelectorAll<HTMLElement>(":scope > [data-slot]") ?? []);
      const drawn = chips.map((chip) => chip.dataset.slot as EmailActionSlot);
      const others = chips.filter((chip) => chip.dataset.slot !== slot);
      const toIndex = slotIndexAt(others.map((chip) => chip.getBoundingClientRect()), move.clientX, move.clientY);
      if (drawn.indexOf(slot) !== toIndex) onMoveSlot(slot, drawn, toIndex, place);
    }

    function end(up: PointerEvent) {
      if (up.pointerId !== pointerId) return;
      document.removeEventListener("pointermove", follow);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      document.body.style.userSelect = "";
      setLifted(null);
    }

    document.addEventListener("pointermove", follow);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
  }

  function handleKey(event: React.KeyboardEvent, button: ToolbarArrangeButton, place: EmailActionPlace, index: number) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onLock();
      return;
    }
    // Down takes a toolbar button into the menu, last; Up brings a menu item
    // out onto the toolbar, just before More.
    if (event.key === (place === "toolbar" ? "ArrowDown" : "ArrowUp")) {
      event.preventDefault();
      event.stopPropagation();
      if (!fitsInMenu(button.slot)) {
        setKeyMove({ slot: button.slot, spoken: `${button.label} stays on the toolbar.` });
        return;
      }
      const to = place === "toolbar" ? "menu" : "toolbar";
      const landing = to === "menu" ? visible.menu.length : Math.max(0, visible.toolbar.indexOf("more"));
      onMoveSlot(button.slot, visible[to], landing, to);
      setKeyMove({ slot: button.slot, spoken: `${button.label}, ${PLACE_NAMES[to]}, ${landing + 1} of ${visible[to].length + 1}` });
      return;
    }
    const last = visible[place].length - 1;
    const toIndex =
      event.key === "ArrowLeft" ? index - 1
      : event.key === "ArrowRight" ? index + 1
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : null;
    if (toIndex === null) return;
    event.preventDefault();
    event.stopPropagation();
    const landing = Math.max(0, Math.min(toIndex, last));
    if (landing === index) return;
    onMoveSlot(button.slot, visible[place], landing, place);
    setKeyMove({ slot: button.slot, spoken: `${button.label}, ${PLACE_NAMES[place]}, ${landing + 1} of ${visible[place].length}` });
  }

  const chip = (button: ToolbarArrangeButton, place: EmailActionPlace, index: number) => (
    <button
      key={button.slot}
      type="button"
      data-slot={button.slot}
      className={cn("rt-arrange-chip", lifted === button.slot && "is-lifted")}
      aria-label={button.label}
      aria-describedby={hintId}
      style={button.color ? { color: button.color } : undefined}
      onPointerDown={(event) => startDrag(event, button.slot)}
      onKeyDown={(event) => handleKey(event, button, place, index)}
    >
      <GripVertical className="rt-arrange-grip" aria-hidden />
      {button.face}
    </button>
  );

  return (
    <>
      <div className="rt-arrange" ref={rowRef} role="group" aria-label="On the toolbar">
        {buttons.map((button, index) => chip(button, "toolbar", index))}
      </div>
      <div className="rt-arrange-actions">
        <button type="button" className="rt-arrange-reset" onClick={onReset}>
          Reset
        </button>
        <button type="button" className="rt-arrange-lock" onClick={onLock}>
          <Lock aria-hidden />
          Lock order
        </button>
      </div>
      <div className="rt-arrange-menu" role="group" aria-label="In the More menu">
        <span className="rt-arrange-label" aria-hidden>
          In the <MoreVertical /> menu
        </span>
        <div className="rt-arrange" ref={menuRef}>
          {menuButtons.map((button, index) => chip(button, "menu", index))}
        </div>
      </div>
      <span id={hintId} className="sr-only">
        Drag a button, or use the arrow keys, to move it: Left and Right along its row, Down into the More menu, Up
        onto the toolbar. Lock order or Escape when you&apos;re done.
      </span>
      <span className="sr-only" aria-live="polite">
        {keyMove?.spoken}
      </span>
    </>
  );
}
