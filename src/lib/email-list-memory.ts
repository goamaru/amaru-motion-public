/** What a mailbox view last showed: its rows, where its next page starts, and
 * the mailbox cursor (Gmail historyId) those rows were read at. */
export interface RememberedList<T> {
  messages: T[];
  nextPageToken?: string;
  nextSnoozeDueAt: string | null;
  historyId: string | null;
}

/**
 * The last list shown for each mailbox view (a folder, category, label or
 * search), so going back to one shows it at once while Gmail is asked again.
 * Kept in memory only, for as long as the screen is, and only for the views
 * shown most recently.
 */
export function createEmailListMemory<T>(maxViews = 12) {
  const views = new Map<string, RememberedList<T>>();
  return {
    recall: (view: string): RememberedList<T> | undefined => views.get(view),
    remember(view: string, list: RememberedList<T>) {
      views.delete(view);
      views.set(view, list);
      while (views.size > maxViews) {
        const oldest = views.keys().next().value;
        if (oldest === undefined) break;
        views.delete(oldest);
      }
    },
  };
}

/** The rows on screen, each taking its state from a newer answer while it is
 * still the same email there. Nothing is added, removed or moved. */
export function refreshRowsInPlace<T extends { id: string }>(current: T[], answer: T[]): T[] {
  const answered = new Map(answer.map((row) => [row.id, row]));
  return current.map((row) => answered.get(row.id) ?? row);
}

/** Whether showing an answer would add, remove or reorder rows on screen. */
export function wouldMoveRows(current: Array<{ id: string }>, answer: Array<{ id: string }>): boolean {
  return current.length !== answer.length || current.some((row, index) => row.id !== answer[index].id);
}
