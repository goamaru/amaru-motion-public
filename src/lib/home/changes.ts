/*
 * What Home changed, kept in module state: Home remounts on every visit, so what it changed must outlive the component.
 *
 * A change hides its card at once. The server keeps its copy of the briefing for 15 seconds, so for a while after
 * a change the next load asks for a briefing built after it (`?fresh=1`), and the card stays hidden until one arrives.
 *
 * No clocks are compared. Each change takes the next number from a counter, a hidden card keeps the number of the
 * change that hid it, and a briefing asked for under a number settles the cards numbered up to it. The one clock
 * here is the browser's own, for the 20 seconds after a change.
 */

/** The server keeps its copy for 15 seconds; the rest is room for a load that runs slow. */
const FRESH_MS = 20_000;

let counter = 0;
let lastChangeAt: number | null = null;
/** The key of each hidden card, with the number of the change that hid it. */
const hidden = new Map<string, number>();

const watchers = new Set<() => void>();
let version = 0;

function hiddenCardsChanged() {
  version++;
  watchers.forEach((watcher) => watcher());
}

/**
 * Home changed something: Mark done, Undo, a saved task, a confirmed or released hold.
 * `hide` is the key of a card to hide until a briefing built after the change arrives.
 */
export function noteChange(hide?: string): void {
  counter++;
  lastChangeAt = Date.now();
  if (!hide) return;
  hidden.set(hide, counter);
  hiddenCardsChanged();
}

/** The change was undone: the card may be drawn again. */
export function restoreItem(key: string): void {
  if (hidden.delete(key)) hiddenCardsChanged();
}

/** `items` without the cards Home has hidden. Rows of Waiting and later share their cards' keys. */
export function withoutHidden<T extends { key: string }>(items: T[]): T[] {
  return hidden.size === 0 ? items : items.filter((item) => !hidden.has(item.key));
}

/**
 * Non-null while anything is hidden, and for 20 seconds after any change: the next load asks for a fresh briefing.
 * The number is the latest change's, to be handed to `settleChanges` once the answer arrives.
 */
export function freshTicket(): number | null {
  const recent = lastChangeAt !== null && Date.now() - lastChangeAt <= FRESH_MS;
  return hidden.size > 0 || recent ? counter : null;
}

/**
 * A fresh briefing asked for under `ticket` has arrived: stop hiding what was hidden by then. What was hidden
 * after the ticket was taken stays hidden, since that answer was built before it.
 *
 * This doesn't tell watchers. The answer that settles also replaces the day, in one update; a draw between the
 * two would show the old day with the cards back.
 */
export function settleChanges(ticket: number): void {
  for (const [key, number] of hidden) if (number <= ticket) hidden.delete(key);
}

/** Calls `watcher` whenever a card is hidden or restored, until the returned function is called. */
export function subscribeChanges(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

/** Moves each time a card is hidden or restored: what a component compares to know it must draw again. */
export function changesVersion(): number {
  return version;
}

/** Back to nothing changed; for tests, since module state would carry one test's changes into the next. */
export function resetChanges(): void {
  counter = 0;
  lastChangeAt = null;
  hidden.clear();
  hiddenCardsChanged();
}
