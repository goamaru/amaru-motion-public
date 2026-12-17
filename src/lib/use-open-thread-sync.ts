import { useEffect, useRef } from "react";

export interface OpenThreadSyncOptions<T> {
  /** The thread currently open in the reading pane, or null when none is. */
  threadId: string | null;
  /** Changes whenever the inbox list reloads; each change re-reads the thread. */
  refreshTick: number;
  fetchThread: (threadId: string) => Promise<T[]>;
  onSynced: (messages: T[]) => void;
  /** Optional initial-load error handling. Callers that already have readable
   * thread data can omit this and keep background refresh failures quiet. */
  onError?: (error: unknown) => void;
}

/**
 * Keep the open thread in step with the mailbox.
 *
 * Without this the thread was loaded once, when it was expanded, and never
 * again: a reply that arrived (or was sent from another client) mid-read never
 * joined the conversation, because every other write to that state only edits
 * or removes messages already in it. The reader saw a thread that was silently
 * missing its newest message with nothing on screen to say so.
 *
 * Re-reads are triggered by `threadId` and `refreshTick` alone. `fetchThread`
 * and `onSynced` are read through refs, so a caller passing inline closures
 * does not turn every render into a network request.
 */
export function useOpenThreadSync<T>({
  threadId,
  refreshTick,
  fetchThread,
  onSynced,
  onError,
}: OpenThreadSyncOptions<T>): void {
  const fetchThreadRef = useRef(fetchThread);
  const onSyncedRef = useRef(onSynced);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    fetchThreadRef.current = fetchThread;
    onSyncedRef.current = onSynced;
    onErrorRef.current = onError;
  });

  useEffect(() => {
    if (!threadId) return;

    // Closing over the thread this effect was started for: leaving it cancels
    // the result rather than letting it land on whatever is open by then.
    let cancelled = false;

    void fetchThreadRef
      .current(threadId)
      .then((messages) => {
        if (cancelled) return;
        onSyncedRef.current(messages);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Most callers intentionally keep background refresh failures quiet.
        // The reading pane passes onError for its first load so it cannot spin
        // forever when the single full-thread request fails.
        onErrorRef.current?.(error);
      });

    return () => {
      cancelled = true;
    };
  }, [refreshTick, threadId]);
}
