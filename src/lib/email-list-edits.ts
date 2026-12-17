type Target = { scope: "thread" | "message"; threadId: string; messageId: string };
type Mark = { isRead?: boolean; isStarred?: boolean };
type Row = { id: string; threadId: string; isRead: boolean; isStarred?: boolean };

/**
 * Read and star marks the reader has just changed on this screen. A list
 * answer that left Gmail before the change would put the old mark back, so for
 * a while the reader's mark is laid over every answer. After that, Gmail's own
 * answer is the truth again: by then it has seen the change, or never will.
 */
export function createEmailListEdits(holdMs = 20_000) {
  const edits = new Map<string, { mark: Mark; until: number }>();
  const key = (target: Target) =>
    target.scope === "thread" ? `thread:${target.threadId}` : `message:${target.messageId}`;
  return {
    record(target: Target, mark: Mark, now = Date.now()) {
      edits.set(key(target), { mark: { ...edits.get(key(target))?.mark, ...mark }, until: now + holdMs });
    },
    /** The change didn't happen: Gmail's answer stands. */
    forget(target: Target) {
      edits.delete(key(target));
    },
    apply<T extends Row>(rows: T[], now = Date.now()): T[] {
      for (const [id, edit] of edits) if (edit.until <= now) edits.delete(id);
      if (edits.size === 0) return rows;
      return rows.map((row) => {
        const mark = { ...edits.get(`thread:${row.threadId}`)?.mark, ...edits.get(`message:${row.id}`)?.mark };
        return Object.keys(mark).length > 0 ? { ...row, ...mark } : row;
      });
    },
  };
}
