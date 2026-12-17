import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changesVersion,
  freshTicket,
  noteChange,
  resetChanges,
  restoreItem,
  settleChanges,
  subscribeChanges,
  withoutHidden,
} from "@/lib/home/changes";

/* What Home changed, kept past the screen: the cards it hid, and when the next load has to ask for a
   briefing built after the change. Time is the browser's own clock, held still here. */

/** Cards as far as this module sees them: a key. */
const cards = (...keys: string[]) => keys.map((key) => ({ key }));

beforeEach(() => {
  vi.useFakeTimers();
  resetChanges();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("A card Home changed", () => {
  it("hides a card until a fresh answer settles it", () => {
    expect(freshTicket()).toBeNull();
    noteChange("task-t1");

    expect(withoutHidden(cards("task-t1", "task-t2"))).toEqual(cards("task-t2"));
    const ticket = freshTicket();
    expect(ticket).not.toBeNull();

    settleChanges(ticket!);
    expect(withoutHidden(cards("task-t1", "task-t2"))).toEqual(cards("task-t1", "task-t2"));
  });

  it("keeps hiding what was hidden after the ticket was taken", () => {
    noteChange("task-t1");
    const ticket = freshTicket()!;
    // Another change lands while the answer to that ticket is on its way: the answer was built before it.
    noteChange("task-t2");

    settleChanges(ticket);
    expect(withoutHidden(cards("task-t1", "task-t2"))).toEqual(cards("task-t1"));
    // The next ask carries a newer number, and its answer settles the rest.
    settleChanges(freshTicket()!);
    expect(withoutHidden(cards("task-t1", "task-t2"))).toEqual(cards("task-t1", "task-t2"));
  });

  it("numbers each change, so an answer can say which changes it was built after", () => {
    noteChange("task-t1");
    const first = freshTicket()!;
    noteChange();
    expect(freshTicket()!).toBeGreaterThan(first);
  });

  it("brings back what was restored", () => {
    noteChange("task-t1");
    noteChange("task-t2");

    restoreItem("task-t1");
    expect(withoutHidden(cards("task-t1", "task-t2"))).toEqual(cards("task-t1"));
    // Restoring one that was never hidden changes nothing.
    restoreItem("task-t9");
    expect(withoutHidden(cards("task-t1", "task-t2"))).toEqual(cards("task-t1"));
  });

  it("hides every card that has the key, in whatever list it is drawn", () => {
    noteChange("hold-h1");
    expect(withoutHidden([...cards("hold-h1"), ...cards("hold-h2")])).toEqual(cards("hold-h2"));
  });
});

describe("Asking for a fresh briefing", () => {
  it("asks for a fresh briefing for 20 seconds after any change", () => {
    expect(freshTicket()).toBeNull();
    noteChange();
    expect(freshTicket()).not.toBeNull();

    // The server keeps its copy for 15 seconds; the margin is for a slow load.
    vi.advanceTimersByTime(20_000);
    expect(freshTicket()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(freshTicket()).toBeNull();
  });

  it("counts the 20 seconds from the latest change", () => {
    noteChange();
    vi.advanceTimersByTime(15_000);
    noteChange();
    vi.advanceTimersByTime(15_000);
    expect(freshTicket()).not.toBeNull();

    vi.advanceTimersByTime(5_001);
    expect(freshTicket()).toBeNull();
  });

  it("keeps asking while a card is hidden, however long ago it was hidden", () => {
    noteChange("task-t1");
    vi.advanceTimersByTime(60_000);
    expect(freshTicket()).not.toBeNull();

    // Once an answer settles it, only the 20 seconds are left to wait out, and they have passed.
    settleChanges(freshTicket()!);
    expect(freshTicket()).toBeNull();
  });

  it("forgets everything on reset", () => {
    noteChange("task-t1");
    resetChanges();
    expect(freshTicket()).toBeNull();
    expect(withoutHidden(cards("task-t1"))).toEqual(cards("task-t1"));
    // Numbering starts over too, so one test's tickets can't leak into the next.
    noteChange();
    expect(freshTicket()).toBe(1);
  });
});

describe("Watching the hidden cards", () => {
  it("tells a watcher when the hidden cards change, and stops when it unsubscribes", () => {
    const watcher = vi.fn();
    const stop = subscribeChanges(watcher);
    const before = changesVersion();

    noteChange("task-t1");
    expect(watcher).toHaveBeenCalledTimes(1);
    expect(changesVersion()).not.toBe(before);

    // Nothing was hidden, so there is nothing to draw differently. Likewise for restoring what isn't hidden.
    noteChange();
    restoreItem("task-t9");
    expect(watcher).toHaveBeenCalledTimes(1);

    restoreItem("task-t1");
    expect(watcher).toHaveBeenCalledTimes(2);

    stop();
    noteChange("task-t2");
    expect(watcher).toHaveBeenCalledTimes(2);
  });

  // The answer that settles a card also replaces the day, in the same update. A draw in between would show the old
  // day with its card back.
  it("stays quiet when an answer settles a card", () => {
    noteChange("task-t1");
    const watcher = vi.fn();
    subscribeChanges(watcher);
    const version = changesVersion();

    settleChanges(freshTicket()!);

    expect(watcher).not.toHaveBeenCalled();
    expect(changesVersion()).toBe(version);
  });
});
