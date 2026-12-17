/** The parts of a message a conversation row aggregates over. */
export interface ThreadRowMessage {
  isRead: boolean;
  isStarred?: boolean;
}

/**
 * Collapse a thread's messages into the single row a list shows.
 *
 * The newest message supplies what the row displays — sender, subject,
 * snippet, time — because that is the state of the conversation. Read and
 * starred state, though, belong to the thread as a whole: Gmail keeps a
 * conversation bold while anything inside it is unread, so reading the newest
 * reply must not quietly clear an older message nobody has opened.
 *
 * Messages arrive oldest first, as Gmail returns a thread.
 */
export function aggregateThreadRow<T extends ThreadRowMessage>(
  summaries: T[]
): T | null {
  const newest = summaries[summaries.length - 1];
  if (!newest) return null;

  return {
    ...newest,
    isRead: summaries.every((message) => message.isRead),
    isStarred: summaries.some((message) => message.isStarred),
  };
}
