"use client";

import { useMemo, useSyncExternalStore } from "react";

/* The order of the reading toolbar's buttons, as arranged with "Arrange
   buttons" in its More menu. Each device keeps its own, like the email text
   size. Star, the pipeline button and Add to calendar show only in some
   layouts, so the order names every button and a layout draws the ones it
   has. */
export const EMAIL_TOOLBAR_SLOTS = ["move", "trash", "star", "pipeline", "calendar", "tasks", "hubspot", "more", "nav"] as const;
export type EmailToolbarSlot = (typeof EMAIL_TOOLBAR_SLOTS)[number];

export const EMAIL_TOOLBAR_ORDER_KEY = "amaru-email-toolbar-order-v1";
const CHANGE_EVENT = "amaru-email-toolbar-order-change";
// What this tab arranged when storage refused to keep it.
let sessionOrder: string | null = null;

/* The More menu's own items. Buttons move between the toolbar and the menu,
   so the saved order lists the toolbar, then "menu", then the menu. An order
   saved before then has no "menu": all of it is the toolbar. */
export const EMAIL_MENU_SLOTS = ["replyAll", "forward", "read", "snooze", "original", "download", "print"] as const;
export type EmailMenuSlot = (typeof EMAIL_MENU_SLOTS)[number];
export type EmailActionSlot = EmailToolbarSlot | EmailMenuSlot;
export type EmailActionPlace = "toolbar" | "menu";
export interface EmailToolbarArrangement {
  order: EmailActionSlot[];
  /** The menu's items, above Arrange buttons. */
  menu: EmailActionSlot[];
}
const MENU = "menu";
const FIRST: readonly string[] = [...EMAIL_TOOLBAR_SLOTS, MENU, ...EMAIL_MENU_SLOTS];
// More and the arrows always stay on the toolbar. So does the pipeline
// button, whose card closes with it, and any button not named here.
const FITS_IN_MENU: readonly EmailActionSlot[] = ["move", "trash", "star", "tasks", "hubspot", ...EMAIL_MENU_SLOTS];

export function fitsInMenu(slot: EmailActionSlot): boolean {
  return FITS_IN_MENU.includes(slot);
}

/** The saved toolbar and menu, cleaned: unknown and repeated entries dropped,
 *  one the save lacks put back after its first-order neighbour, and a button
 *  that can't be in the menu put back on the toolbar. */
export function resolveToolbarArrangement(saved: string | null): EmailToolbarArrangement {
  let parsed: unknown = null;
  try {
    parsed = saved ? JSON.parse(saved) : null;
  } catch {
    parsed = null;
  }
  const order: string[] = [...new Set(Array.isArray(parsed) ? parsed.filter((entry) => FIRST.includes(entry)) : [])];
  if (!order.includes(MENU)) order.push(MENU);
  FIRST.forEach((slot, index) => {
    if (order.includes(slot)) return;
    const neighbour = FIRST.slice(0, index).findLast((earlier) => order.includes(earlier));
    order.splice(neighbour ? order.indexOf(neighbour) + 1 : 0, 0, slot);
  });
  const toolbar = order.slice(0, order.indexOf(MENU)) as EmailActionSlot[];
  const menu = order.slice(order.indexOf(MENU) + 1) as EmailActionSlot[];
  return { order: [...toolbar, ...menu.filter((slot) => !fitsInMenu(slot))], menu: menu.filter(fitsInMenu) };
}

/** The toolbar's saved order (see resolveToolbarArrangement). */
export function resolveToolbarOrder(saved: string | null): EmailActionSlot[] {
  return resolveToolbarArrangement(saved).order;
}

/** Moves a button to `toIndex` among the `visible` ones; the hidden ones keep
 *  their places in the order. */
export function moveToolbarSlot(
  order: readonly EmailActionSlot[],
  visible: readonly EmailActionSlot[],
  slot: EmailActionSlot,
  toIndex: number
): EmailActionSlot[] {
  const others = visible.filter((other) => other !== slot);
  const next = order.filter((other) => other !== slot);
  const before = others[Math.max(0, Math.min(toIndex, others.length))];
  const at = before ? next.indexOf(before) : next.indexOf(others[others.length - 1]) + 1;
  next.splice(at, 0, slot);
  return next;
}

/** Moves a button to `toIndex` among the `visible` ones in `place`, the
 *  toolbar or the menu; with no place, in the one it's in. */
export function placeToolbarSlot(
  arranged: EmailToolbarArrangement,
  slot: EmailActionSlot,
  visible: readonly EmailActionSlot[],
  toIndex: number,
  place: EmailActionPlace = arranged.menu.includes(slot) ? "menu" : "toolbar"
): EmailToolbarArrangement {
  if (place === "menu" && !fitsInMenu(slot)) return arranged;
  const order = arranged.order.filter((other) => other !== slot);
  const menu = arranged.menu.filter((other) => other !== slot);
  return place === "menu"
    ? { order, menu: moveToolbarSlot(menu, visible, slot, toIndex) }
    : { order: moveToolbarSlot(order, visible, slot, toIndex), menu };
}

/** Where a dragged button lands: past every button whose middle the pointer
 *  has passed, reading a wrapped toolbar row by row. A pointer that drifts
 *  above or below the toolbar still reads along it. */
export function slotIndexAt(
  rects: ReadonlyArray<{ left: number; width: number; top: number; bottom: number }>,
  x: number,
  y: number
): number {
  if (rects.length === 0) return 0;
  const rowY = Math.max(
    Math.min(...rects.map((rect) => rect.top)),
    Math.min(y, Math.max(...rects.map((rect) => rect.bottom)))
  );
  return rects.filter((rect) => rowY > rect.bottom || (rowY >= rect.top && rect.left + rect.width / 2 < x)).length;
}

function readSaved(): string | null {
  if (sessionOrder !== null) return sessionOrder;
  try {
    return window.localStorage.getItem(EMAIL_TOOLBAR_ORDER_KEY);
  } catch {
    return null;
  }
}

function writeSaved(value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(EMAIL_TOOLBAR_ORDER_KEY);
    else window.localStorage.setItem(EMAIL_TOOLBAR_ORDER_KEY, value);
    sessionOrder = null;
  } catch {
    // Storage can be readable but unwritable, such as when its quota is full.
    sessionOrder = value;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === EMAIL_TOOLBAR_ORDER_KEY || event.key === null) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/** Moves a button and saves the order at once: there's no draft to lose. */
function moveSlot(slot: EmailActionSlot, visible: readonly EmailActionSlot[], toIndex: number, place?: EmailActionPlace) {
  const { order, menu } = placeToolbarSlot(resolveToolbarArrangement(readSaved()), slot, visible, toIndex, place);
  writeSaved(JSON.stringify([...order, MENU, ...menu]));
}

function resetOrder() {
  writeSaved(null);
}

export function useEmailToolbarOrder() {
  const saved = useSyncExternalStore(subscribe, readSaved, () => null);
  const { order, menu } = useMemo(() => resolveToolbarArrangement(saved), [saved]);
  return { order, menu, moveSlot, resetOrder };
}
