import { describe, expect, it } from "vitest";
import {
  fitsInMenu,
  moveToolbarSlot,
  placeToolbarSlot,
  resolveToolbarArrangement,
  resolveToolbarOrder,
  slotIndexAt,
  type EmailMenuSlot,
  type EmailToolbarSlot,
} from "../use-email-toolbar-order";

const FIRST_ORDER: EmailToolbarSlot[] = ["move", "trash", "star", "pipeline", "calendar", "tasks", "hubspot", "more", "nav"];

describe("resolveToolbarOrder", () => {
  it("starts in the toolbar's first order when nothing is saved", () => {
    expect(resolveToolbarOrder(null)).toEqual(FIRST_ORDER);
  });

  it("keeps a saved order", () => {
    const saved = ["nav", "more", "move", "trash", "star", "pipeline", "calendar", "tasks", "hubspot"];
    expect(resolveToolbarOrder(JSON.stringify(saved))).toEqual(saved);
  });

  it("adds Add to calendar after Pipeline in an order saved before the button existed", () => {
    const saved = ["nav", "more", "move", "trash", "star", "pipeline", "tasks", "hubspot"];
    expect(resolveToolbarOrder(JSON.stringify(saved))).toEqual([
      "nav", "more", "move", "trash", "star", "pipeline", "calendar", "tasks", "hubspot",
    ]);
  });

  it("drops unknown and repeated buttons, and puts a missing one after its first-order neighbour", () => {
    expect(resolveToolbarOrder(JSON.stringify(["nav", "tasks", "move", "bogus", "tasks"]))).toEqual([
      "nav", "tasks", "hubspot", "more", "move", "trash", "star", "pipeline", "calendar",
    ]);
  });

  it("falls back to the first order when what's saved isn't a list", () => {
    expect(resolveToolbarOrder("not json")).toEqual(FIRST_ORDER);
    expect(resolveToolbarOrder('{"move":0}')).toEqual(FIRST_ORDER);
  });
});

describe("moveToolbarSlot", () => {
  // A conversation without a thread stack hides Star, on a computer the
  // pipeline button sits by the sender, and a draft has no Add to calendar,
  // so those three aren't in the toolbar.
  const visible = ["move", "trash", "tasks", "hubspot", "more", "nav"] as const;

  it("moves a button among the ones showing and keeps the hidden ones where they were", () => {
    expect(moveToolbarSlot(FIRST_ORDER, [...visible], "trash", 3)).toEqual([
      "move", "star", "pipeline", "calendar", "tasks", "hubspot", "trash", "more", "nav",
    ]);
  });

  it("moves a button to the front", () => {
    expect(moveToolbarSlot(FIRST_ORDER, [...visible], "nav", 0)).toEqual([
      "nav", "move", "trash", "star", "pipeline", "calendar", "tasks", "hubspot", "more",
    ]);
  });

  it("moves a button to the end", () => {
    expect(moveToolbarSlot(FIRST_ORDER, [...visible], "move", 5)).toEqual([
      "trash", "star", "pipeline", "calendar", "tasks", "hubspot", "more", "nav", "move",
    ]);
  });

  it("keeps a move past either end inside the row", () => {
    expect(moveToolbarSlot(FIRST_ORDER, [...visible], "trash", -1)).toEqual([
      "trash", "move", "star", "pipeline", "calendar", "tasks", "hubspot", "more", "nav",
    ]);
    expect(moveToolbarSlot(FIRST_ORDER, [...visible], "trash", 9)).toEqual([
      "move", "star", "pipeline", "calendar", "tasks", "hubspot", "more", "nav", "trash",
    ]);
  });
});

describe("slotIndexAt", () => {
  // Three 40px buttons, 10px apart, on one row: centres at 20, 70 and 120.
  const row = [
    { left: 0, width: 40, top: 0, bottom: 32 },
    { left: 50, width: 40, top: 0, bottom: 32 },
    { left: 100, width: 40, top: 0, bottom: 32 },
  ];

  it("counts the buttons whose middle the pointer has passed", () => {
    expect(slotIndexAt(row, 10, 16)).toBe(0);
    expect(slotIndexAt(row, 75, 16)).toBe(2);
    expect(slotIndexAt(row, 200, 16)).toBe(3);
  });

  it("reads a pointer that drifts above or below a one-row toolbar by where it is along the row", () => {
    expect(slotIndexAt(row, 75, -4)).toBe(2);
    expect(slotIndexAt(row, 75, 40)).toBe(2);
  });

  it("reads a wrapped toolbar row by row", () => {
    const wrapped = [...row, { left: 0, width: 40, top: 40, bottom: 72 }];
    // Below the first row, every button on it is passed, whatever the x.
    expect(slotIndexAt(wrapped, 10, 56)).toBe(3);
    // Above the second row, nothing on it is.
    expect(slotIndexAt(wrapped, 130, 16)).toBe(3);
  });
});

const FIRST_MENU: EmailMenuSlot[] = ["replyAll", "forward", "read", "snooze", "original", "download", "print"];

describe("resolveToolbarArrangement", () => {
  it("starts with the first toolbar and the first menu when nothing is saved", () => {
    expect(resolveToolbarArrangement(null)).toEqual({ order: FIRST_ORDER, menu: FIRST_MENU });
    expect(resolveToolbarArrangement("not json")).toEqual({ order: FIRST_ORDER, menu: FIRST_MENU });
  });

  // The toolbar's own buttons come from FIRST_ORDER, so a button added to it
  // later doesn't change what these expect.
  it("keeps an order saved before buttons could move into the menu, with nothing moved in or out", () => {
    const saved = [...FIRST_ORDER].reverse();
    expect(resolveToolbarArrangement(JSON.stringify(saved))).toEqual({ order: saved, menu: FIRST_MENU });
  });

  it("reads the toolbar, then the menu after \"menu\"", () => {
    const order = [...FIRST_ORDER.filter((slot) => slot !== "hubspot"), "snooze"];
    const menu = ["print", "replyAll", "forward", "read", "hubspot", "original", "download"];
    const saved = JSON.stringify([...order, "menu", ...menu]);
    expect(resolveToolbarArrangement(saved)).toEqual({ order, menu });
    // The toolbar's order alone, as before.
    expect(resolveToolbarOrder(saved)).toEqual(order);
  });

  it("drops unknown and repeated entries, and puts a missing one after its first-order neighbour, wherever that is", () => {
    // Tasks was moved into the menu, so HubSpot, missing, follows it there.
    const saved = ["move", "trash", "bogus", "star", "pipeline", "more", "nav", "menu", "trash", "download", "tasks", "replyAll", "forward", "read", "snooze", "menu"];
    expect(resolveToolbarArrangement(JSON.stringify(saved))).toEqual({
      order: FIRST_ORDER.filter((slot) => slot !== "tasks" && slot !== "hubspot"),
      menu: ["download", "print", "tasks", "hubspot", "replyAll", "forward", "read", "snooze", "original"],
    });
  });

  it("keeps More, the arrows and the pipeline button on the toolbar whatever is saved", () => {
    const saved = ["move", "trash", "star", "tasks", "hubspot", "menu", "more", "replyAll", "forward", "nav", "read", "snooze", "pipeline", "original", "download", "print"];
    const { order, menu } = resolveToolbarArrangement(JSON.stringify(saved));
    expect(menu).toEqual(FIRST_MENU);
    expect(order).toEqual(expect.arrayContaining(["more", "nav", "pipeline"]));
  });
});

describe("placeToolbarSlot", () => {
  const first = { order: FIRST_ORDER, menu: FIRST_MENU };
  // The toolbar as a computer draws it for a single email, and a menu without
  // Reply all, as for an email only to you.
  const toolbar = ["move", "trash", "tasks", "hubspot", "more", "nav"] as const;
  const menu = ["forward", "read", "snooze", "original", "download", "print"] as const;

  it("moves a toolbar button into the menu among the items showing, and keeps the hidden ones where they were", () => {
    expect(placeToolbarSlot(first, "hubspot", [...menu], 0, "menu")).toEqual({
      order: FIRST_ORDER.filter((slot) => slot !== "hubspot"),
      menu: ["replyAll", "hubspot", "forward", "read", "snooze", "original", "download", "print"],
    });
  });

  it("brings a menu item out onto the toolbar", () => {
    // Fifth of the ones showing: just before More.
    expect(placeToolbarSlot(first, "snooze", [...toolbar], 4, "toolbar")).toEqual({
      order: FIRST_ORDER.flatMap((slot) => (slot === "more" ? ["snooze", "more"] : [slot])),
      menu: ["replyAll", "forward", "read", "original", "download", "print"],
    });
  });

  it("moves within the place it's in when no place is given", () => {
    expect(placeToolbarSlot(first, "print", [...menu], 0)).toEqual({
      order: FIRST_ORDER,
      menu: ["replyAll", "print", "forward", "read", "snooze", "original", "download"],
    });
    expect(placeToolbarSlot(first, "trash", [...toolbar], 3)).toEqual({
      order: moveToolbarSlot(FIRST_ORDER, [...toolbar], "trash", 3),
      menu: FIRST_MENU,
    });
  });

  it("puts a button first in a menu with nothing showing", () => {
    const empty = { order: [...FIRST_ORDER, ...FIRST_MENU], menu: [] };
    expect(placeToolbarSlot(empty, "trash", [], 0, "menu")).toEqual({
      order: [...FIRST_ORDER, ...FIRST_MENU].filter((slot) => slot !== "trash"),
      menu: ["trash"],
    });
  });

  it("never puts More, the arrows or the pipeline button in the menu", () => {
    for (const slot of ["more", "nav", "pipeline"] as const) {
      expect(fitsInMenu(slot)).toBe(false);
      expect(placeToolbarSlot(first, slot, [...menu], 0, "menu")).toEqual(first);
    }
    for (const slot of ["move", "trash", "star", "tasks", "hubspot", ...FIRST_MENU] as const) expect(fitsInMenu(slot)).toBe(true);
  });
});
