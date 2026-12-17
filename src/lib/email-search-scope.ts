/** Search-scope resolution for the email list. Pure; no React, no I/O. */

export type EmailFolder =
  | "inbox"
  | "starred"
  | "sent"
  | "drafts"
  | "trash"
  | "important"
  | "all";

export type EmailCategory = "all" | "primary" | "social" | "promotions" | "updates";

/**
 * Folders an all-mail search cannot reach: Gmail's `q` excludes trash and spam
 * by default, and drafts are not returned by ordinary queries. A search started
 * from inside these stays put, so results still match what is on screen.
 */
const SELF_SCOPED_FOLDERS = new Set<EmailFolder>(["trash", "drafts"]);
const ATTACHMENT_SEARCH_ALIASES = new Set([
  "attachment",
  "attachments",
  "has attachment",
  "has attachments",
  "with attachment",
  "with attachments",
]);
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADDRESSED_EMAIL = /^(from|to|cc)\s*:?\s*([^\s@]+@[^\s@]+\.[^\s@]+)$/i;

/**
 * Convert short phrases people naturally type into Gmail's explicit query
 * grammar. Advanced Gmail queries remain untouched, so operators such as
 * `filename:proposal.pdf` and `has:attachment` can still be combined freely.
 */
export function normalizeEmailSearchQuery(search?: string): string | null {
  const query = search?.trim().replace(/\s+/g, " ") ?? "";
  if (!query) return null;

  if (ATTACHMENT_SEARCH_ALIASES.has(query.toLowerCase())) {
    return "has:attachment";
  }

  const addressedMatch = query.match(ADDRESSED_EMAIL);
  if (addressedMatch) {
    return `${addressedMatch[1]!.toLowerCase()}:${addressedMatch[2]}`;
  }

  if (EMAIL_ADDRESS.test(query)) {
    return `{from:${query} to:${query} cc:${query}}`;
  }

  return query;
}

export interface EmailListScope {
  /** Folder to request; null when a labelId is used instead. */
  folder: EmailFolder | null;
  /** Inbox category tab; null when it does not apply. */
  category: EmailCategory | null;
  /** Gmail label id; null when a folder is used instead. */
  labelId: string | null;
  /** Trimmed query, or null when there is no search. */
  q: string | null;
  /** True when the search left the active folder/label to cover all mail. */
  searchesAllMail: boolean;
}

/**
 * Decide what to ask the API for, given where the user is reading and what they
 * typed.
 *
 * A folder is *browsing* state; a query is *retrieval* state. Gmail's API ANDs
 * `labelIds` with `q` ("Only return threads with labels that match all of the
 * specified label IDs"), so letting a search inherit the folder filter silently
 * restricted every query to threads still in the Inbox and still classified
 * Primary — hiding archived, Sent and non-Primary mail. Searching therefore
 * drops the browsing filter and covers all mail, as Gmail's own search box does.
 * Users who want to narrow can still type operators (`in:inbox`, `label:x`).
 */
export function resolveEmailListScope(input: {
  folder: EmailFolder;
  category?: EmailCategory;
  labelId?: string | null;
  search?: string;
}): EmailListScope {
  const q = normalizeEmailSearchQuery(input.search);
  const labelId = input.labelId || null;

  if (q && !SELF_SCOPED_FOLDERS.has(input.folder)) {
    return { folder: "all", category: null, labelId: null, q, searchesAllMail: true };
  }

  if (labelId) {
    return { folder: null, category: null, labelId, q, searchesAllMail: false };
  }

  const category =
    input.folder === "inbox" && input.category && input.category !== "all"
      ? input.category
      : null;

  return { folder: input.folder, category, labelId: null, q, searchesAllMail: false };
}
