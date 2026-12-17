const STORAGE_PREFIX = "motion:recent-move-folders:v1:";
const MAX_RECENT_FOLDERS = 5;

function storageKey(mailbox: string): string | null {
  const address = mailbox.trim().toLowerCase();
  return address ? STORAGE_PREFIX + encodeURIComponent(address) : null;
}

/** Store only label IDs. Names and availability always come from this mailbox. */
export function readRecentMoveFolders(mailbox: string): string[] {
  const key = storageKey(mailbox);
  if (!key || typeof window === "undefined") return [];
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))]
      .slice(0, MAX_RECENT_FOLDERS);
  } catch {
    return [];
  }
}

/** Call after Gmail confirms a move, never on selection or an unknown result. */
export function rememberMoveFolder(mailbox: string, destinationId: string): string[] {
  const key = storageKey(mailbox);
  if (!key || !destinationId || typeof window === "undefined") return [];
  const ids = [destinationId, ...readRecentMoveFolders(mailbox).filter((id) => id !== destinationId)]
    .slice(0, MAX_RECENT_FOLDERS);
  try {
    window.localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // Storage can be blocked or full. Moving mail still works.
  }
  return ids;
}
