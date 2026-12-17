/**
 * Conversations the Email screen already holds. Gmail charges about as much
 * for one conversation's list row as for twenty list calls, so a list request
 * names the conversations the screen holds and the version (Gmail historyId)
 * each copy is at. The server leaves those rows blank while Gmail lists the
 * same version, and the screen fills them in from its own copies.
 */

/** As much as the server reads of a request's held conversations. */
export const KNOWN_THREADS_MAX = 100;

/** What these helpers need of a list row. `kept` marks a row the server left
 * blank: everything in it but the conversation and its version is empty. */
export interface VersionedRow {
  threadId: string;
  threadHistoryId?: string;
  kept?: true;
}

const THREAD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const HISTORY_ID = /^\d{1,20}$/;

/** The `known` query value: each held conversation once, with its version. */
export function knownThreadsParam(rows: Iterable<VersionedRow>): string {
  const pairs = new Map<string, string>();
  for (const row of rows) {
    if (pairs.size >= KNOWN_THREADS_MAX) break;
    if (row.threadHistoryId && !pairs.has(row.threadId)) pairs.set(row.threadId, row.threadHistoryId);
  }
  return [...pairs].map(([thread, version]) => `${thread}:${version}`).join(",");
}

/** The held conversations a `known` value names, leaving out anything that
 * isn't a Gmail thread ID and historyId. */
export function parseKnownThreads(value: string | null | undefined): Map<string, string> {
  const known = new Map<string, string>();
  for (const pair of (value ?? "").split(",")) {
    if (known.size >= KNOWN_THREADS_MAX) break;
    const [thread, version, extra] = pair.split(":");
    if (extra === undefined && THREAD_ID.test(thread ?? "") && HISTORY_ID.test(version ?? "")) known.set(thread, version);
  }
  return known;
}

/** Keeps the newest copy Gmail sent of each conversation, for as long as it is
 * among the `max` seen most recently. Only copies that carry their version. */
export function rememberServerRows<T extends VersionedRow>(store: Map<string, T>, rows: Iterable<T>, max = 500): void {
  for (const row of rows) {
    if (row.kept || !row.threadHistoryId) continue;
    store.delete(row.threadId);
    store.set(row.threadId, row);
  }
  while (store.size > max) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

/** The copies, as Gmail sent them, of the conversations a view shows. */
export function heldRowsFor<T extends VersionedRow>(
  shown: Iterable<{ threadId: string }>,
  store: ReadonlyMap<string, T>,
  max = KNOWN_THREADS_MAX
): Map<string, T> {
  const held = new Map<string, T>();
  for (const { threadId } of shown) {
    if (held.size >= max) break;
    const copy = store.get(threadId);
    if (copy?.threadHistoryId) held.set(threadId, copy);
  }
  return held;
}

/** An answer with each blank row filled in from the copy held at that
 * version. A blank row with no such copy can't be shown, so it is left out. */
export function fillKeptRows<T extends VersionedRow>(rows: T[], held: ReadonlyMap<string, T>): T[] {
  return rows.flatMap((row) => {
    if (!row.kept) return [row];
    const copy = held.get(row.threadId);
    return copy && copy.threadHistoryId === row.threadHistoryId ? [copy] : [];
  });
}
