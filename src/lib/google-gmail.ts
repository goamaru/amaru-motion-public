import { runGmailRequest, gmailRetryAfter } from "./gmail-quota";
import { google, gmail_v1 } from "googleapis";
import { query } from "./db";
import { htmlToPlainText } from "./email-format";
import { type EmailAttachment } from "./email-attachments";
import { addressHeaderLine, textHeaderLine } from "./mime-header";
import {
  extractMessageAttachments,
  type GmailMessageAttachment,
} from "./gmail-message-parts";
import { getSetting } from "./settings";
import { aggregateThreadRow } from "./gmail-thread-row";
import { requireActingUserId } from "./acting-user";
import {
  invalidateGoogleAccountTokens,
  readGoogleAccountTokens,
  writeGoogleAccessToken,
} from "./google-account-tokens";
import {
  createTtlCache,
  getCachedValue,
  type TtlCacheEntry,
} from "./runtime-cache";
import { errorForLog } from "./log-error";

const GMAIL_LIST_TTL_MS = 10_000;
const GMAIL_FULL_MESSAGE_TTL_MS = 15_000;
const GMAIL_THREAD_TTL_MS = 15_000;
const GMAIL_LABELS_TTL_MS = 60_000;
/* Brief cache for mailbox-wide counts. Clients coalesce action bursts and
   refresh periodically for reconciliation, not on every deletion. */
const GMAIL_UNREAD_COUNTS_TTL_MS = 15_000;
const GMAIL_CACHE_MAX_ENTRIES = 500;

/* These caches outlive a request and are shared by every caller in the
   process, so each key carries the mailbox it belongs to. Gmail's own list
   keys ("INBOX:20:") are identical between accounts — without the prefix one
   user's inbox listing would be served straight to another. */
const listCache = new Map<string, TtlCacheEntry<PaginatedMessages>>();
const fullMessageCache = new Map<string, TtlCacheEntry<FullMessage>>();
const threadSummaryCache = new Map<string, TtlCacheEntry<InboxMessage[]>>();
const threadFullCache = new Map<string, TtlCacheEntry<FullMessage[]>>();
const labelsCache = new Map<
  string,
  TtlCacheEntry<Array<{ id: string; name: string; type: string }>>
>();
const unreadCountsCache = new Map<string, TtlCacheEntry<UnreadCounts>>();

/* A list row's conversation, kept with the historyId it was read at. Gmail
   moves a thread's historyId whenever anything in it changes — a new message,
   read or unread, a star, a label — so while threads.list reports the same
   historyId the copy is what threads.get would answer now, however long ago it
   was read. No timer or refresh has to throw it away; only room does. */
const THREAD_ROW_MAX_ENTRIES = 1_000;
const threadRows = new Map<string, { historyId: string; summaries: InboxMessage[] }>();
const threadRowReads = new Map<string, Promise<ThreadSummaries>>();

/** Namespaces a cache key to one mailbox. */
async function mailboxKey(...parts: Array<string | number | undefined>): Promise<string> {
  const userId = await requireActingUserId();
  return [userId, ...parts.map((part) => part ?? "")].join("\u0000");
}

function getMapCacheEntry<T>(
  cache: Map<string, TtlCacheEntry<T>>,
  key: string
): TtlCacheEntry<T> {
  let entry = cache.get(key);
  if (!entry) {
    entry = createTtlCache<T>();
    cache.set(key, entry);

    while (cache.size > GMAIL_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  return entry;
}

async function invalidateGmailCaches(target?: { threadId?: string; messageId?: string }, preserveLoadingLists = false): Promise<void> {
  const prefix = await mailboxKey() + "\u0000";
  for (const cache of [listCache, unreadCountsCache]) {
    for (const [key, entry] of cache) if (key.startsWith(prefix) && !(preserveLoadingLists && cache === listCache && entry.inFlight)) cache.delete(key);
  }
  for (const cache of [threadSummaryCache, threadFullCache]) {
    for (const [key, entry] of cache) {
      if (!key.startsWith(prefix)) continue;
      const affected = !target || (target.threadId && key.endsWith("\u0000" + target.threadId)) ||
        (target.messageId && (!entry.hasValue || entry.value?.some(message => message.id === target.messageId)));
      if (affected) cache.delete(key);
    }
  }
  for (const [key, entry] of fullMessageCache) {
    if (key.startsWith(prefix) && (!target || !entry.hasValue ||
      entry.value?.threadId === target.threadId || entry.value?.id === target.messageId)) fullMessageCache.delete(key);
  }
}

/** Explicit refreshes must not reuse a warm list or thread snapshot, even when
 * routed to a different server instance from the preceding Gmail mutation. */
export async function refreshGmailMailbox(): Promise<void> {
  await invalidateGmailCaches();
}

/** The same for one conversation: right after a send, the instance answering
 * may hold a copy of the thread from before the email joined it. Only that
 * thread's copies go — the lists and counts keep theirs, so reading one
 * conversation fresh costs Gmail one request, not a mailbox's worth. */
export async function refreshGmailThread(threadId: string): Promise<void> {
  const prefix = await mailboxKey() + "\u0000";
  const suffix = "\u0000" + threadId;
  for (const cache of [threadSummaryCache, threadFullCache]) {
    for (const key of cache.keys()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) cache.delete(key);
    }
  }
  for (const [key, entry] of fullMessageCache) {
    if (key.startsWith(prefix) && entry.value?.threadId === threadId) fullMessageCache.delete(key);
  }
}

function googleApiStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;

  const candidate = error as {
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown };
  };
  const rawStatus =
    candidate.response?.status ?? candidate.status ?? candidate.code;
  const status =
    typeof rawStatus === "string" && rawStatus.trim()
      ? Number(rawStatus)
      : rawStatus;

  return typeof status === "number" && Number.isFinite(status)
    ? status
    : undefined;
}

export function isGoogleApiNotFound(error: unknown): boolean {
  return googleApiStatus(error) === 404;
}

export function invalidateGmailTokenCache(): void {
  invalidateGoogleAccountTokens();
}

function logGmailTiming(
  operation: string,
  startedAt: number,
  detail?: Record<string, unknown>
): void {
  const durationMs = Date.now() - startedAt;
  if (detail && Object.keys(detail).length > 0) {
    console.info(`[gmail] ${operation} ${durationMs}ms`, detail);
    return;
  }
  console.info(`[gmail] ${operation} ${durationMs}ms`);
}

function buildListCacheKey(
  scope: string,
  params: {
    maxResults: number;
    category?: GmailCategory;
    folder?: GmailFolder;
    labelId?: string;
    searchQuery?: string;
    pageToken?: string;
  }
): string {
  return JSON.stringify({
    scope,
    maxResults: params.maxResults,
    category: params.category ?? null,
    folder: params.folder ?? null,
    labelId: params.labelId ?? null,
    searchQuery: params.searchQuery?.trim() || null,
    pageToken: params.pageToken ?? null,
  });
}

interface ThreadSummaries {
  historyId?: string;
  summaries: InboxMessage[];
}

/** One conversation's messages as list summaries, oldest first, with the
 * historyId Gmail read them at. Asks only for what a summary is built from. */
async function readThreadSummaries(
  gmail: gmail_v1.Gmail,
  threadId: string
): Promise<ThreadSummaries> {
  const startedAt = Date.now();
  const thread = await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.get({
    userId: "me",
    id: threadId,
    format: "metadata",
    metadataHeaders: ["From", "To", "Subject", "Date"],
    fields: "historyId,messages(id,threadId,labelIds,snippet,internalDate,payload/headers)",
  }));

  const messages = thread.data.messages ?? [];

  messages.sort((a, b) => {
    const aDate = Number(a.internalDate ?? 0);
    const bDate = Number(b.internalDate ?? 0);
    return aDate - bDate;
  });

  const summaries = messages.map(buildInboxMessage);
  logGmailTiming("threads.get(metadata)", startedAt, {
    threadId,
    count: summaries.length,
  });
  return { historyId: thread.data.historyId ?? undefined, summaries };
}

async function getThreadSummariesCached(
  gmail: gmail_v1.Gmail,
  threadId: string
): Promise<InboxMessage[]> {
  const cacheEntry = getMapCacheEntry(threadSummaryCache, await mailboxKey("thread-summary", threadId));

  return getCachedValue(cacheEntry, GMAIL_THREAD_TTL_MS, async () =>
    (await readThreadSummaries(gmail, threadId)).summaries
  );
}

/** A listed conversation's summaries: the kept copy while Gmail lists the
 * same historyId, otherwise one fresh read shared by every list asking. */
async function getListedThreadSummaries(
  gmail: gmail_v1.Gmail,
  threadId: string,
  historyId: string | null | undefined
): Promise<{ summaries: InboxMessage[]; reused: boolean }> {
  // Without a historyId nothing proves a copy current: only the brief one serves.
  if (!historyId) return { summaries: await getThreadSummariesCached(gmail, threadId), reused: false };

  const key = await mailboxKey("thread-row", threadId);
  const kept = threadRows.get(key);
  if (kept?.historyId === historyId) {
    keepThreadRow(key, kept);
    return { summaries: kept.summaries, reused: true };
  }

  const readKey = `${key}\u0000${historyId}`;
  let read = threadRowReads.get(readKey);
  if (!read) {
    read = readThreadSummaries(gmail, threadId).finally(() => threadRowReads.delete(readKey));
    threadRowReads.set(readKey, read);
  }
  const fresh = await read;
  if (fresh.historyId) keepThreadRow(key, { historyId: fresh.historyId, summaries: fresh.summaries });
  return { summaries: fresh.summaries, reused: false };
}

/** Rows listed most recently are the last to make room. */
function keepThreadRow(key: string, row: { historyId: string; summaries: InboxMessage[] }): void {
  threadRows.delete(key);
  threadRows.set(key, row);
  while (threadRows.size > THREAD_ROW_MAX_ENTRIES) {
    const oldestKey = threadRows.keys().next().value;
    if (oldestKey === undefined) break;
    threadRows.delete(oldestKey);
  }
}

/** Conversations the screen asking already holds: thread ID → historyId. */
export type KnownThreads = ReadonlyMap<string, string>;

interface ThreadListRequest {
  cacheKey: string;
  maxResults: number;
  labelIds?: string[];
  q?: string;
  pageToken?: string;
  known?: KnownThreads;
}

async function listThreadsWithLatestMessages(
  gmail: gmail_v1.Gmail,
  request: ThreadListRequest
): Promise<PaginatedMessages> {
  // Blank rows are only for the screen that holds them: no shared copy.
  if (request.known?.size) return readThreadList(gmail, request);
  const cacheEntry = getMapCacheEntry(listCache, await mailboxKey("list", request.cacheKey));
  return getCachedValue(cacheEntry, GMAIL_LIST_TTL_MS, () => readThreadList(gmail, request));
}

/** A row the screen holds at the version Gmail lists: nothing to read. */
function keptThreadRow(threadId: string, threadHistoryId: string): InboxMessage {
  return {
    id: threadId, threadId, threadHistoryId, kept: true,
    from: "", to: "", subject: "", snippet: "", date: "", isRead: true,
  };
}

async function readThreadList(
  gmail: gmail_v1.Gmail,
  request: ThreadListRequest
): Promise<PaginatedMessages> {
  const startedAt = Date.now();
  const historyId = await getMailboxHistoryId();
  const listRes = await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.list({
    userId: "me",
    maxResults: request.maxResults,
    ...(request.labelIds && request.labelIds.length > 0
      ? { labelIds: request.labelIds }
      : {}),
    ...(request.q ? { q: request.q } : {}),
    ...(request.pageToken ? { pageToken: request.pageToken } : {}),
    // Each thread's historyId says whether its kept row is still current.
    fields: "threads(id,historyId),nextPageToken",
  }));

  const threadIds = listRes.data.threads ?? [];
  if (threadIds.length === 0) {
    logGmailTiming("threads.list", startedAt, {
      count: 0,
      q: request.q ?? null,
      labelIds: request.labelIds?.join(",") ?? null,
    });
    return { messages: [], nextPageToken: undefined, historyId };
  }

  let reused = 0;
  let held = 0;
  const messages = (
    await Promise.all(
      threadIds.map(async (ref) => {
        if (!ref.id) return null;
        if (ref.historyId && request.known?.get(ref.id) === ref.historyId) {
          held += 1;
          return keptThreadRow(ref.id, ref.historyId);
        }
        const listed = await getListedThreadSummaries(gmail, ref.id, ref.historyId);
        if (listed.reused) reused += 1;
        const row = aggregateThreadRow(listed.summaries);
        return row && ref.historyId ? { ...row, threadHistoryId: ref.historyId } : row;
      })
    )
  ).filter((message): message is InboxMessage => message !== null);

  logGmailTiming("threads.list", startedAt, {
    count: messages.length,
    // Rows the screen holds, rows kept from an earlier read, and
    // conversations Gmail was asked for.
    held,
    reused,
    fetched: threadIds.length - held - reused,
    q: request.q ?? null,
    labelIds: request.labelIds?.join(",") ?? null,
    pageToken: request.pageToken ?? null,
  });

  return {
    messages,
    historyId,
    nextPageToken: listRes.data.nextPageToken ?? undefined,
  };
}

async function listMessagesWithMetadata(
  gmail: gmail_v1.Gmail,
  request: ThreadListRequest
): Promise<PaginatedMessages> {
  return listThreadsWithLatestMessages(gmail, request);
}

/**
 * Get an authenticated Gmail client.
 * Handles token refresh automatically (mirrors google-calendar.ts).
 */
export async function getGmailClient(): Promise<gmail_v1.Gmail> {
  const userId = await requireActingUserId();
  const tokens = await readGoogleAccountTokens(userId);
  if (!tokens) {
    throw new Error("No Google account linked. Please sign in first.");
  }

  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );

  oauth2Client.setCredentials({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expiry_date: tokens.expires_at * 1000,
  });

  /* Bound to the user resolved above rather than re-resolved on the event:
     the refresh fires asynchronously, by which time the request that owned
     the session may be gone. Nothing waits on this listener, so a failed save
     is logged here rather than left unhandled; the next request refreshes
     again. */
  oauth2Client.on("tokens", async (newTokens) => {
    if (newTokens.access_token && newTokens.expiry_date) {
      try {
        await writeGoogleAccessToken(
          userId,
          newTokens.access_token,
          Math.floor(newTokens.expiry_date / 1000)
        );
      } catch (error) {
        console.warn("[gmail] couldn't keep a refreshed access token:", errorForLog(error));
      }
    }
  });

  return google.gmail({ version: "v1", auth: oauth2Client, retry: false });
}

async function getSenderIdentity(gmail: gmail_v1.Gmail): Promise<{
  displayName: string;
  emailAddress: string;
}> {
  const userId = await requireActingUserId();
  const [fromName, profile, users] = await Promise.all([
    getSetting("email_from_name", "Arturo Natella"),
    runGmailRequest(await requireActingUserId(), () => gmail.users.getProfile({ userId: "me" })),
    /* Scoped to the acting user: the unqualified form returned whichever row
       came first, so a fallback could have addressed mail as someone else. */
    query<{ email: string | null }>(
      `SELECT email FROM users WHERE id = $1 AND email IS NOT NULL LIMIT 1`,
      [userId]
    ),
  ]);

  const emailAddress = profile.data.emailAddress ?? users[0]?.email ?? "";
  if (!emailAddress) {
    throw new Error("Could not determine the Gmail sender address for this account.");
  }

  return {
    displayName: fromName.trim() || "Arturo Natella",
    emailAddress,
  };
}

/* ─── Types ──────────────────────────────────────────── */

export interface InboxMessage {
  id: string;
  threadId: string;
  /** Present when this list row represents an editable Gmail draft. */
  draftId?: string;
  from: string;
  to: string;
  subject: string;
  snippet: string;
  date: string;
  isRead: boolean;
  isStarred?: boolean;
  labels?: string[];
  snoozeState?: "active" | "due";
  snoozedUntil?: string;
  /** The conversation's Gmail historyId when it was listed: the row is current
   * while Gmail lists the same one. */
  threadHistoryId?: string;
  /** Left blank because the screen asking holds this conversation at
   * `threadHistoryId` (see email-held-rows.ts). Only its IDs are filled in. */
  kept?: true;
}

export interface FullMessage extends InboxMessage {
  body: string;
  attachments: GmailMessageAttachment[];
  /** Raw Message-ID header value, used for threading (In-Reply-To / References). */
  messageId?: string;
  /** Raw CC header value. */
  cc?: string;
}

export interface PaginatedMessages {
  /** Cursor captured before loading these rows; cached together to avoid skipping arrivals. */
  historyId?: string;
  messages: InboxMessage[];
  nextPageToken?: string;
}

export interface GmailLabel {
  id: string;
  name: string;
  type: string;
}

export type EmailMode = "new" | "reply" | "reply-all" | "forward";

export interface SendEmailOptions {
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  attachments?: EmailAttachment[];
  cc?: string;
  bcc?: string;
  /** Gmail thread ID — required for reply/reply-all/forward to stay in the same thread. */
  threadId?: string;
  /** Message-ID of the message being replied to (becomes In-Reply-To header). */
  inReplyTo?: string;
  /** Space-separated Message-IDs for the References header (full ancestry chain). */
  references?: string;
  mode?: EmailMode;
}

/* ─── Helpers ────────────────────────────────────────── */

function getHeader(
  headers: gmail_v1.Schema$MessagePartHeader[] | undefined,
  name: string
): string {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function buildInboxMessage(msg: gmail_v1.Schema$Message): InboxMessage {
  const headers = msg.payload?.headers;
  const labelIds = msg.labelIds ?? [];

  return {
    id: msg.id!,
    threadId: msg.threadId!,
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    subject: getHeader(headers, "Subject"),
    snippet: msg.snippet ?? "",
    date: getHeader(headers, "Date"),
    isRead: !labelIds.includes("UNREAD"),
    isStarred: labelIds.includes("STARRED"),
    labels: labelIds,
  };
}

function decodeBase64Url(data: string): string {
  const base64 = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(base64, "base64").toString("utf-8");
}

function extractBody(payload: gmail_v1.Schema$MessagePart | undefined): string {
  if (!payload) return "";

  // Simple text/plain or text/html body
  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }

  // Multipart: walk parts looking for text/html first, then text/plain
  if (payload.parts) {
    const htmlPart = payload.parts.find((p) => p.mimeType === "text/html");
    if (htmlPart?.body?.data) return decodeBase64Url(htmlPart.body.data);

    const textPart = payload.parts.find((p) => p.mimeType === "text/plain");
    if (textPart?.body?.data) return decodeBase64Url(textPart.body.data);

    // Nested multipart (e.g., multipart/alternative inside multipart/mixed)
    for (const part of payload.parts) {
      if (part.parts) {
        const nested = extractBody(part);
        if (nested) return nested;
      }
    }
  }

  return "";
}

/* ─── API functions ──────────────────────────────────── */

/** Gmail category label mapping */
export type GmailCategory = "primary" | "social" | "promotions" | "updates";

const CATEGORY_LABELS: Record<GmailCategory, string> = {
  primary: "CATEGORY_PERSONAL",
  social: "CATEGORY_SOCIAL",
  promotions: "CATEGORY_PROMOTIONS",
  updates: "CATEGORY_UPDATES",
};

/**
 * List recent inbox thread rows, optionally filtered by Gmail category tab.
 * Each row uses the latest message in the matching thread so reply activity
 * surfaces the conversation like Gmail.
 */
export async function listInboxMessages(
  maxResults = 20,
  category?: GmailCategory
): Promise<InboxMessage[]> {
  const gmail = await getGmailClient();

  const labelIds = ["INBOX"];
  if (category) {
    labelIds.push(CATEGORY_LABELS[category]);
  }

  const result = await listMessagesWithMetadata(gmail, {
    cacheKey: buildListCacheKey("inbox", { maxResults, category }),
    maxResults,
    labelIds,
  });

  return result.messages;
}

/**
 * Strip \r and \n from a header value to prevent MIME header injection.
 */
function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]/g, "");
}

function encodeHeaderParameter(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function escapeHeaderDisplayName(value: string): string {
  return sanitizeHeader(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function formatAddressHeader(name: string, email: string): string {
  return `"${escapeHeaderDisplayName(name)}" <${sanitizeHeader(email)}>`;
}

/**
 * Build a FullMessage object from a raw Gmail message resource.
 */
function buildFullMessage(msg: gmail_v1.Schema$Message): FullMessage {
  const headers = msg.payload?.headers;
  const labelIds = msg.labelIds ?? [];

  return {
    id: msg.id!,
    threadId: msg.threadId!,
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    cc: getHeader(headers, "Cc") || undefined,
    subject: getHeader(headers, "Subject"),
    snippet: msg.snippet ?? "",
    date: getHeader(headers, "Date"),
    isRead: !labelIds.includes("UNREAD"),
    isStarred: labelIds.includes("STARRED"),
    labels: labelIds,
    body: extractBody(msg.payload),
    attachments: extractMessageAttachments(msg.payload),
    messageId: getHeader(headers, "Message-ID") || undefined,
  };
}

/**
 * Get the full content of a single message.
 */
export async function getMessage(messageId: string): Promise<FullMessage> {
  const gmail = await getGmailClient();
  const cacheEntry = getMapCacheEntry(fullMessageCache, await mailboxKey("message", messageId));

  return getCachedValue(cacheEntry, GMAIL_FULL_MESSAGE_TTL_MS, async () => {
    const startedAt = Date.now();
    const msg = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.get({
      userId: "me",
      id: messageId,
      format: "full",
    }));
    const fullMessage = buildFullMessage(msg.data);
    logGmailTiming("messages.get(full)", startedAt, { messageId });
    return fullMessage;
  });
}

/** Recent individual sent messages for user-triggered hold discovery.
 * Unlike the Sent screen's thread rows, this never substitutes a later inbox
 * reply for the message Motion itself sent. */
export async function listRecentSentMessages(
  after: Date,
  maxResults = 30
): Promise<FullMessage[]> {
  const gmail = await getGmailClient();
  const listed = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.list({
    userId: "me",
    labelIds: ["SENT"],
    q: `after:${Math.floor(after.getTime() / 1000)}`,
    maxResults,
  }));

  const messages = await Promise.all(
    (listed.data.messages ?? []).map(async ({ id }) => {
      if (!id) return null;
      const result = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.get({
        userId: "me",
        id,
        format: "full",
      }));
      return buildFullMessage(result.data);
    })
  );

  return messages.filter((message): message is FullMessage => message !== null);
}

/**
 * Get the original raw MIME source for a single message, byte for byte — what
 * an .eml download must hold. Decoding it to text first would corrupt 8-bit
 * bodies sent in any charset other than UTF-8.
 */
export async function getRawMessageBytes(messageId: string): Promise<Buffer> {
  const gmail = await getGmailClient();
  const startedAt = Date.now();
  const msg = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.get({
    userId: "me",
    id: messageId,
    format: "raw",
  }));

  const raw = msg.data.raw;
  if (!raw) {
    throw new Error("Raw email source is not available for this message.");
  }

  logGmailTiming("messages.get(raw)", startedAt, { messageId });
  return Buffer.from(raw, "base64url");
}

/**
 * Get the original raw MIME source for a single message, as text to display.
 */
export async function getRawMessage(messageId: string): Promise<string> {
  return (await getRawMessageBytes(messageId)).toString("utf-8");
}

/**
 * Download an attachment's raw data as a Buffer.
 */
export async function getAttachment(
  messageId: string,
  attachmentId: string
): Promise<Buffer> {
  const gmail = await getGmailClient();
  const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.attachments.get({
    userId: "me",
    messageId,
    id: attachmentId,
  }));
  const data = res.data.data;
  if (!data) throw new Error("Attachment data is empty");
  // Gmail returns base64url-encoded data
  return Buffer.from(data, "base64url");
}

/**
 * The calendar invitation an email carries, as iCalendar text: the part
 * Outlook, Teams and Google put in an invite, written into the message or
 * kept as an .ics attachment. Null when the email has none.
 */
export async function getCalendarInvite(messageId: string): Promise<string | null> {
  const gmail = await getGmailClient();
  const msg = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.get({
    userId: "me",
    id: messageId,
    format: "full",
  }));
  const part = findCalendarPart(msg.data.payload);
  if (part?.body?.data) return decodeBase64Url(part.body.data);
  if (part?.body?.attachmentId) {
    return (await getAttachment(messageId, part.body.attachmentId)).toString("utf-8");
  }
  return null;
}

function findCalendarPart(
  part: gmail_v1.Schema$MessagePart | undefined
): gmail_v1.Schema$MessagePart | null {
  if (!part) return null;
  const mimeType = part.mimeType?.toLowerCase() ?? "";
  if (mimeType === "text/calendar" || mimeType === "application/ics" || part.filename?.toLowerCase().endsWith(".ics")) {
    return part;
  }
  for (const child of part.parts ?? []) {
    const found = findCalendarPart(child);
    if (found) return found;
  }
  return null;
}

/**
 * Fetch every part of a message so it can travel with a forward.
 *
 * Inline images are collected alongside ordinary files and keep their
 * Content-IDs, because the quoted body still refers to them by `cid:`. Drop
 * them and the forwarded message arrives full of broken images.
 *
 * Resolved on the server rather than in the browser: the bytes are already in
 * Gmail, and routing a 20 MB attachment down to the client only to send it
 * straight back up wastes both ends of the connection.
 */
export async function collectForwardAttachments(
  messageId: string
): Promise<EmailAttachment[]> {
  const message = await getMessage(messageId);

  return Promise.all(
    message.attachments.map(async (attachment): Promise<EmailAttachment> => ({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      content: await getAttachment(messageId, attachment.attachmentId),
      ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
    }))
  );
}

/* A drafts.list page holds up to 500 ids. A mailbox with more open drafts than
   this is not worth an unbounded crawl on every thread read; past it, a draft
   simply stays read-only, as every draft in a thread was before. */
const THREAD_DRAFT_LOOKUP_MAX_PAGES = 4;

/**
 * Gmail's thread view returns an unsent draft as a plain message carrying the
 * DRAFT label — without the draft's own id, which is what every draft write
 * (update, send, delete) is addressed by. Only the drafts listing pairs the
 * two, so a thread holding a draft looks its id up there. A failed lookup
 * leaves the draft readable rather than failing the conversation around it.
 */
async function withThreadDraftIds(
  gmail: gmail_v1.Gmail,
  messages: FullMessage[]
): Promise<FullMessage[]> {
  const unmatched = new Set(
    messages
      .filter((message) => message.labels?.includes("DRAFT"))
      .map((message) => message.id)
  );
  if (unmatched.size === 0) return messages;

  const draftIds = new Map<string, string>();
  try {
    let pageToken: string | undefined;
    for (
      let page = 0;
      page < THREAD_DRAFT_LOOKUP_MAX_PAGES && unmatched.size > 0;
      page += 1
    ) {
      const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.list({
        userId: "me",
        maxResults: 500,
        ...(pageToken ? { pageToken } : {}),
      }));
      for (const draft of res.data.drafts ?? []) {
        const messageId = draft.message?.id;
        if (draft.id && messageId && unmatched.delete(messageId)) {
          draftIds.set(messageId, draft.id);
        }
      }
      pageToken = res.data.nextPageToken ?? undefined;
      if (!pageToken) break;
    }
  } catch (error) {
    // Ids already found still make their drafts editable.
    console.error("[gmail] drafts.list failed while reading a thread", errorForLog(error));
  }
  if (unmatched.size > 0) {
    console.warn("[gmail] thread drafts left read-only without a draft id", {
      count: unmatched.size,
    });
  }

  return messages.map((message) => {
    const draftId = draftIds.get(message.id);
    return draftId ? { ...message, draftId } : message;
  });
}

/**
 * Get all messages in a thread, sorted oldest-first. An unsent draft among them
 * carries its `draftId`, so it can be edited where it sits.
 */
export async function getThread(threadId: string): Promise<FullMessage[]> {
  const gmail = await getGmailClient();
  const cacheEntry = getMapCacheEntry(threadFullCache, await mailboxKey("thread-full", threadId));

  return getCachedValue(cacheEntry, GMAIL_THREAD_TTL_MS, async () => {
    const startedAt = Date.now();
    const thread = await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.get({
      userId: "me",
      id: threadId,
      format: "full",
    }));

    const messages = thread.data.messages ?? [];

    messages.sort((a, b) => {
      const aDate = Number(a.internalDate ?? 0);
      const bDate = Number(b.internalDate ?? 0);
      return aDate - bDate;
    });

    const fullMessages = await withThreadDraftIds(gmail, messages.map(buildFullMessage));
    logGmailTiming("threads.get(full)", startedAt, {
      threadId,
      count: fullMessages.length,
    });
    return fullMessages;
  });
}

/**
 * Get thread messages as lightweight metadata for sidebar rendering.
 */
export async function getThreadSummaries(threadId: string): Promise<InboxMessage[]> {
  const gmail = await getGmailClient();
  return getThreadSummariesCached(gmail, threadId);
}

/**
 * Get the latest message summary in a thread.
 */
export async function getLatestThreadSummary(threadId: string): Promise<InboxMessage | null> {
  const summaries = await getThreadSummaries(threadId);
  return summaries[summaries.length - 1] ?? null;
}

/**
 * Send an email via Gmail.
 * Supports new, reply, reply-all, and forward modes with proper MIME threading headers.
 */
export async function sendEmail({
  to,
  subject,
  body,
  htmlBody,
  attachments,
  cc,
  bcc,
  threadId,
  inReplyTo,
  references,
  mode = "new",
}: SendEmailOptions): Promise<{ id: string; threadId: string }> {
  const gmail = await getGmailClient();
  const sender = await getSenderIdentity(gmail);

  const rawMessage = buildRawMime({
    from: formatAddressHeader(sender.displayName, sender.emailAddress),
    to,
    subject,
    body,
    htmlBody,
    attachments,
    cc,
    // Gmail delivers blind copies only from the raw message's Bcc header.
    bcc,
    inReplyTo,
    references,
    mode,
  });
  const encoded = encodeBase64Url(rawMessage);

  const requestBody: gmail_v1.Schema$Message = { raw: encoded };
  if (threadId) requestBody.threadId = threadId;

  const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.send({
    userId: "me",
    requestBody,
  }));
  await invalidateGmailCaches();

  return {
    id: res.data.id!,
    threadId: res.data.threadId!,
  };
}

/**
 * Move a message to a label/folder (add label, optionally remove INBOX).
 */
export async function moveToLabel(
  messageId: string,
  addLabelIds: string[],
  removeLabelIds: string[] = []
): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: { addLabelIds, removeLabelIds },
  }));
  await invalidateGmailCaches({ messageId });
}

/**
 * Move a thread to a label/folder (add label, optionally remove INBOX).
 */
export async function moveThreadToLabel(
  threadId: string,
  addLabelIds: string[],
  removeLabelIds: string[] = []
): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: { addLabelIds, removeLabelIds },
  }));
  await invalidateGmailCaches({ threadId });
}

/**
 * List all user labels (for label picker UI).
 */
export async function listLabels(): Promise<
  Array<{ id: string; name: string; type: string; color?: string }>
> {
  const gmail = await getGmailClient();
  const cacheEntry = getMapCacheEntry(labelsCache, await mailboxKey("labels"));
  return getCachedValue(cacheEntry, GMAIL_LABELS_TTL_MS, async () => {
    const startedAt = Date.now();
    const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.labels.list({ userId: "me" }));
    const labels = (res.data.labels ?? []).map((l) => ({
      id: l.id!,
      name: l.name!,
      type: l.type ?? "user",
      // Gmail only returns a color when the user has actually set one on the
      // label; pass it through so the UI can honour their own colour choices.
      ...(l.color?.backgroundColor ? { color: l.color.backgroundColor } : {}),
    }));
    logGmailTiming("labels.list", startedAt, { count: labels.length });
    return labels;
  });
}

/** Gmail already has a label by this name, or a system one that claims it. */
export class GmailLabelExistsError extends Error {
  constructor() {
    super("A folder with that name already exists.");
    this.name = "GmailLabelExistsError";
  }
}

/** Gmail won't take the name: one it keeps for itself (Trash, Spam, Sent). */
export class GmailLabelNameRefusedError extends Error {
  constructor() {
    super("Gmail doesn't allow that folder name. Try another.");
    this.name = "GmailLabelNameRefusedError";
  }
}

/**
 * Make a label, which Motion's screens call a folder. It shows in Gmail's own
 * label list and on the messages filed under it. The `gmail.modify` scope
 * covers it. Throws {@link GmailLabelExistsError} when the name is taken, and
 * {@link GmailLabelNameRefusedError} when Gmail won't take it at all.
 */
export async function createLabel(
  name: string
): Promise<{ id: string; name: string; type: "user" }> {
  const gmail = await getGmailClient();
  const cacheKey = await mailboxKey("labels");
  const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.labels.create({
    userId: "me",
    requestBody: { name, labelListVisibility: "labelShow", messageListVisibility: "show" },
  })).catch((error: unknown) => {
    const status = googleApiStatus(error);
    if (status === 400) throw new GmailLabelNameRefusedError();
    if (status !== 409) throw error;
    // Gmail has the name, so the list kept here is out of date.
    labelsCache.delete(cacheKey);
    throw new GmailLabelExistsError();
  });
  // The next list has to come from Gmail to include it.
  labelsCache.delete(cacheKey);
  if (!res.data.id) throw new Error("Gmail did not return the new folder.");
  return { id: res.data.id, name: res.data.name ?? name, type: "user" };
}

/** Unread totals for the folders Motion shows, keyed by Gmail label id. */
export type UnreadCounts = Record<string, number>;

const UNREAD_COUNT_LABEL_IDS = [
  "INBOX",
  "STARRED",
  "IMPORTANT",
  "SPAM",
  "CATEGORY_PERSONAL",
  "CATEGORY_SOCIAL",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_UPDATES",
  "CATEGORY_FORUMS",
] as const;

/**
 * Unread totals straight from Gmail.
 *
 * Counting the rows Motion happens to have loaded answers a different
 * question — "unread among the most recent page" — and drifts further from
 * the mailbox the further someone scrolls. Gmail keeps the real figure on the
 * label itself, but only `labels.get` returns it; `labels.list` omits counts
 * entirely, so each folder needs its own lookup.
 *
 * Threads rather than messages, because the list shows conversations.
 * Category counts are Inbox-only and capped at 100 (displayed as 99+).
 */
export async function getUnreadCounts(
  labelIds: readonly string[] = UNREAD_COUNT_LABEL_IDS
): Promise<UnreadCounts> {
  const gmail = await getGmailClient();
  const cacheEntry = getMapCacheEntry(
    unreadCountsCache,
    await mailboxKey("unread-counts", labelIds.join(","))
  );

  return getCachedValue(cacheEntry, GMAIL_UNREAD_COUNTS_TTL_MS, async () => {
    const startedAt = Date.now();
    const entries = await Promise.all(
      labelIds.map(async (labelId) => {
        try {
          if (labelId.startsWith("CATEGORY_")) {
            // Category label totals include archived mail. Tabs browse Inbox,
            // so count that intersection. Bound work to one page and show 99+
            // for larger mailboxes; resultSizeEstimate is not an exact count.
            const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.list({
              userId: "me", labelIds: ["INBOX", "UNREAD", labelId], maxResults: 100,
            }));
            return [labelId, res.data.nextPageToken ? 100 : (res.data.threads?.length ?? 0)] as const;
          }
          const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.labels.get({ userId: "me", id: labelId }));
          return [labelId, res.data.threadsUnread ?? 0] as const;
        } catch (error) {
          if (gmailRetryAfter(error) !== null) throw error;
          /* A mailbox need not have every label — Spam and the category tabs
             are absent when the user has turned them off. A missing folder is
             not an error, and one absent label must not cost the whole set. */
          if (!isGoogleApiNotFound(error)) {
            console.warn(
              `[gmail] Could not read the unread count for ${labelId}:`,
              error instanceof Error ? error.message : error
            );
          }
          // A transient failure is unknown, not zero. The client retains the
          // last successful value for omitted labels.
          return isGoogleApiNotFound(error) ? [labelId, 0] as const : null;
        }
      })
    );

    logGmailTiming("labels.get(unread)", startedAt, { count: entries.length });
    return Object.fromEntries(entries.filter((entry) => entry !== null));
  });
}

/* ─── Drafts ───────────────────────────────────────────── */

export interface DraftSummary {
  draftId: string;
  messageId: string;
  threadId: string;
  to: string;
  subject: string;
  snippet: string;
  date: string;
}

export interface PaginatedDrafts {
  drafts: DraftSummary[];
  nextPageToken?: string;
}

export interface EditableDraft {
  draftId: string;
  messageId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  threadId: string;
  inReplyTo?: string;
  references?: string;
  mode: EmailMode;
  attachments: GmailMessageAttachment[];
}

/**
 * Build a raw MIME message string. Shared between sendEmail and draft operations.
 */
function buildRawMime({
  from,
  to,
  subject,
  body,
  htmlBody,
  attachments,
  bcc,
  cc,
  inReplyTo,
  references,
  mode = "new",
}: {
  from: string;
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  bcc?: string;
  attachments?: EmailAttachment[];
  cc?: string;
  inReplyTo?: string;
  references?: string;
  mode?: EmailMode;
}): string {
  const safeFrom = sanitizeHeader(from);
  const safeBcc = bcc ? sanitizeHeader(bcc) : undefined;
  const safeToHeader = sanitizeHeader(to);
  const safeSubject = sanitizeHeader(subject);
  const safeCc = cc ? sanitizeHeader(cc) : undefined;

  // Names and subjects outside ASCII travel encoded; see mime-header.ts.
  const headerLines: string[] = [
    addressHeaderLine("From", safeFrom),
    addressHeaderLine("To", safeToHeader),
    textHeaderLine("Subject", safeSubject),
  ];

  if (safeCc) headerLines.push(addressHeaderLine("Cc", safeCc));
  if (inReplyTo) headerLines.push(`In-Reply-To: ${sanitizeHeader(inReplyTo)}`);
  if (safeBcc) headerLines.push(addressHeaderLine("Bcc", safeBcc));
  if (references) headerLines.push(`References: ${sanitizeHeader(references)}`);
  if (mode === "forward") headerLines.push(addressHeaderLine("X-Forwarded-To", safeToHeader));
  if (mode !== "new") headerLines.push(`X-Amaru-Mode: ${mode}`);

  headerLines.push("MIME-Version: 1.0");

  const plainBody = body.trim() || htmlToPlainText(htmlBody ?? "");
  const normalizedAttachments = attachments ?? [];

  if (!htmlBody?.trim() && normalizedAttachments.length === 0) {
    headerLines.push('Content-Type: text/plain; charset="UTF-8"');
    headerLines.push("Content-Transfer-Encoding: 8bit");
    return [...headerLines, "", plainBody].join("\r\n");
  }

  const alternativeBoundary = `amaru-motion-alt-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const alternativeBody = [
    `--${alternativeBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    plainBody,
  ];

  if (htmlBody?.trim()) {
    alternativeBody.push(
      "",
      `--${alternativeBoundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      htmlBody.trim()
    );
  }

  alternativeBody.push("", `--${alternativeBoundary}--`);

  if (normalizedAttachments.length === 0) {
    headerLines.push(
      `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`
    );
    return [...headerLines, "", ...alternativeBody].join("\r\n");
  }

  const mixedBoundary = `amaru-motion-mixed-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  headerLines.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);

  const parts = [
    ...headerLines,
    "",
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
    "",
    ...alternativeBody,
  ];

  for (const attachment of normalizedAttachments) {
    const safeFilename = attachment.filename
      .replace(/[\r\n]/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .trim() || "attachment";
    const encodedFilename = encodeHeaderParameter(safeFilename);
    const safeMimeType =
      attachment.mimeType.replace(/[\r\n]/g, "").trim() || "application/octet-stream";

    parts.push(
      "",
      `--${mixedBoundary}`,
      `Content-Type: ${safeMimeType}; name="${safeFilename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: ${attachment.contentId ? "inline" : "attachment"}; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`,
      ...(attachment.contentId
        ? [`Content-ID: <${sanitizeHeader(attachment.contentId).replace(/[<>]/g, "")}>`]
        : []),
      "",
      wrapBase64(attachment.content.toString("base64"))
    );
  }

  parts.push("", `--${mixedBoundary}--`);
  return parts.join("\r\n");
}

function encodeBase64Url(raw: string): string {
  return Buffer.from(raw)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Create a draft email.
 */
export async function createDraft(options: {
  to: string;
  bcc?: string;
  subject: string;
  body: string;
  htmlBody?: string;
  attachments?: EmailAttachment[];
  cc?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  mode?: EmailMode;
}): Promise<{ draftId: string; messageId: string }> {
  const gmail = await getGmailClient();
  const sender = await getSenderIdentity(gmail);
  const rawMessage = buildRawMime({
    from: formatAddressHeader(sender.displayName, sender.emailAddress),
    ...options,
  });
  const encoded = encodeBase64Url(rawMessage);

  const requestBody: gmail_v1.Schema$Message = { raw: encoded };
  if (options.threadId) requestBody.threadId = options.threadId;

  const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.create({
    userId: "me",
    requestBody: { message: requestBody },
  }));
  await invalidateGmailCaches();

  return {
    draftId: res.data.id!,
    messageId: res.data.message?.id ?? "",
  };
}

/**
 * Update an existing draft.
 */
export async function updateDraft(
  draftId: string,
  options: {
    bcc?: string;
    to: string;
    subject: string;
    body: string;
    htmlBody?: string;
    attachments?: EmailAttachment[];
    cc?: string;
    threadId?: string;
    inReplyTo?: string;
    references?: string;
    mode?: EmailMode;
    /** Attachment ids omitted here are intentionally removed from the draft. */
    keepAttachmentIds?: string[];
  }
): Promise<EditableDraft> {
  const gmail = await getGmailClient();
  const sender = await getSenderIdentity(gmail);
  const current = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.get({
    userId: "me",
    id: draftId,
    format: "full",
  }));
  const currentMessageId = current.data.message?.id ?? "";
  const currentAttachments = extractMessageAttachments(current.data.message?.payload);
  const keepAttachmentIds = new Set(
    options.keepAttachmentIds ?? currentAttachments.map((attachment) => attachment.attachmentId)
  );
  const retainedAttachments = currentAttachments.filter((attachment) =>
    keepAttachmentIds.has(attachment.attachmentId)
  );
  const retainedAttachmentData = await Promise.all(
    retainedAttachments.map(async (attachment): Promise<EmailAttachment> => {
      if (!currentMessageId) {
        throw new Error("Draft attachment is missing its Gmail message id.");
      }
      const response = await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.attachments.get({
        userId: "me",
        messageId: currentMessageId,
        id: attachment.attachmentId,
      }));
      if (!response.data.data) {
        throw new Error(`Draft attachment "${attachment.filename}" is empty.`);
      }
      return {
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        content: Buffer.from(response.data.data, "base64url"),
        ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
      };
    })
  );
  const rawMessage = buildRawMime({
    from: formatAddressHeader(sender.displayName, sender.emailAddress),
    ...options,
    attachments: [...retainedAttachmentData, ...(options.attachments ?? [])],
  });
  const encoded = encodeBase64Url(rawMessage);

  const requestBody: gmail_v1.Schema$Message = { raw: encoded };
  if (options.threadId) requestBody.threadId = options.threadId;

  const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.update({
    userId: "me",
    id: draftId,
    requestBody: { message: requestBody },
  }));
  await invalidateGmailCaches();

  return getDraft(res.data.id!);
}

/**
 * Send a draft.
 */
export async function sendDraft(draftId: string): Promise<{ id: string; threadId: string }> {
  const gmail = await getGmailClient();

  const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.send({
    userId: "me",
    requestBody: { id: draftId },
  }));
  await invalidateGmailCaches();

  return {
    id: res.data.id!,
    threadId: res.data.threadId!,
  };
}

/**
 * Delete a draft permanently.
 */
export async function deleteDraft(draftId: string): Promise<void> {
  const gmail = await getGmailClient();
  try {
    await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.delete({ userId: "me", id: draftId }));
  } catch (error) {
    // Discard is intentionally idempotent. A second click or a delayed client
    // request can race a successful delete; Gmail reports that harmless state
    // as a 404.
    if (!isGoogleApiNotFound(error)) throw error;
    console.info("[gmail] drafts.delete skipped already-missing draft", {
      draftId,
    });
  }
  await invalidateGmailCaches();
}

/**
 * List drafts with metadata.
 */
export async function listDraftsPage(
  maxResults = 25,
  pageToken?: string,
  searchQuery?: string
): Promise<PaginatedDrafts> {
  const gmail = await getGmailClient();

  const listRes = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.list({
    userId: "me",
    maxResults,
    ...(pageToken ? { pageToken } : {}),
    ...(searchQuery?.trim() ? { q: searchQuery.trim() } : {}),
  }));

  const drafts = listRes.data.drafts ?? [];
  if (drafts.length === 0) {
    return { drafts: [], nextPageToken: listRes.data.nextPageToken ?? undefined };
  }

  const results = (
    await Promise.all(
      drafts.map(async (draft) => {
        const draftId = draft.id;
        if (!draftId) return null;

        try {
          const full = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.get({
            userId: "me",
            id: draftId,
            format: "metadata",
          }));

          const headers = full.data.message?.payload?.headers;

          return {
            draftId,
            messageId: full.data.message?.id ?? "",
            threadId: full.data.message?.threadId ?? "",
            to: getHeader(headers, "To"),
            subject: getHeader(headers, "Subject"),
            snippet: full.data.message?.snippet ?? "",
            date:
              getHeader(headers, "Date") ||
              (full.data.message?.internalDate
                ? new Date(Number(full.data.message.internalDate)).toUTCString()
                : ""),
          };
        } catch (error) {
          // Gmail's draft list can briefly retain an id immediately after that
          // draft is discarded. One stale id must not take down the entire
          // Drafts folder.
          if (!isGoogleApiNotFound(error)) throw error;
          console.info("[gmail] drafts.list skipped stale draft", { draftId });
          return null;
        }
      })
    )
  ).filter((draft): draft is DraftSummary => draft !== null);

  return {
    drafts: results,
    nextPageToken: listRes.data.nextPageToken ?? undefined,
  };
}

export async function listDrafts(maxResults = 25): Promise<DraftSummary[]> {
  const result = await listDraftsPage(maxResults);
  return result.drafts;
}

/**
 * Get a draft's full content for editing.
 */
export async function getDraft(draftId: string): Promise<EditableDraft> {
  const gmail = await getGmailClient();

  const res = await runGmailRequest(await requireActingUserId(), () => gmail.users.drafts.get({
    userId: "me",
    id: draftId,
    format: "full",
  }));

  const headers = res.data.message?.payload?.headers;

  const inReplyTo = getHeader(headers, "In-Reply-To") || undefined;
  const references = getHeader(headers, "References") || undefined;
  const forwardedTo = getHeader(headers, "X-Forwarded-To") || undefined;
  const savedMode = getHeader(headers, "X-Amaru-Mode");
  const mode: EmailMode =
    savedMode === "reply" || savedMode === "reply-all" || savedMode === "forward"
      ? savedMode
      : forwardedTo
        ? "forward"
        : inReplyTo
          ? "reply"
          : "new";

  return {
    draftId: res.data.id!,
    messageId: res.data.message?.id ?? "",
    to: getHeader(headers, "To"),
    cc: getHeader(headers, "Cc") || "",
    bcc: getHeader(headers, "Bcc") || "",
    subject: getHeader(headers, "Subject"),
    body: extractBody(res.data.message?.payload),
    threadId: res.data.message?.threadId ?? "",
    inReplyTo,
    references,
    mode,
    attachments: extractMessageAttachments(res.data.message?.payload),
  };
}

export async function getDraftForDelivery(draftId: string): Promise<{
  draft: EditableDraft;
  attachments: EmailAttachment[];
}> {
  const draft = await getDraft(draftId);
  const attachments = await Promise.all(
    draft.attachments.map(async (attachment): Promise<EmailAttachment> => ({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      content: await getAttachment(draft.messageId, attachment.attachmentId),
      ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
    }))
  );

  return { draft, attachments };
}

function wrapBase64(value: string): string {
  return value.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

/* ─── Gmail actions ─────────────────────────────────── */

export type GmailFolder = "inbox" | "starred" | "sent" | "drafts" | "trash" | "important" | "all";

const FOLDER_QUERY: Record<GmailFolder, { labelIds?: string[]; q?: string }> = {
  inbox: { labelIds: ["INBOX"] },
  starred: { labelIds: ["STARRED"] },
  sent: { labelIds: ["SENT"] },
  drafts: { labelIds: ["DRAFT"] },
  trash: { labelIds: ["TRASH"] },
  important: { labelIds: ["IMPORTANT"] },
  all: {},
};

/**
 * List thread rows by folder/label using the latest message in each thread.
 * Supports optional search query and category filter.
 */
export async function listMessagesByFolder(
  folder: GmailFolder,
  maxResults = 25,
  searchQuery?: string,
  category?: GmailCategory,
  pageToken?: string,
  known?: KnownThreads
): Promise<PaginatedMessages> {
  const gmail = await getGmailClient();

  const config = FOLDER_QUERY[folder];
  const labelIds = [...(config.labelIds ?? [])];

  if (category && folder === "inbox") {
    labelIds.push(CATEGORY_LABELS[category]);
  }

  // Combine folder query with user search
  const queryParts: string[] = [];
  if (config.q) queryParts.push(config.q);
  if (searchQuery?.trim()) queryParts.push(searchQuery.trim());
  const q = queryParts.length > 0 ? queryParts.join(" ") : undefined;

  return listMessagesWithMetadata(gmail, {
    cacheKey: buildListCacheKey("folder", {
      folder,
      maxResults,
      category,
      searchQuery,
      pageToken,
    }),
    maxResults,
    ...(labelIds.length > 0 ? { labelIds } : {}),
    ...(q ? { q } : {}),
    ...(pageToken ? { pageToken } : {}),
    ...(known ? { known } : {}),
  });
}

/**
 * List thread rows for a specific Gmail label ID using the latest message in each thread.
 */
export async function listMessagesByLabel(
  labelId: string,
  maxResults = 25,
  searchQuery?: string,
  pageToken?: string,
  known?: KnownThreads
): Promise<PaginatedMessages> {
  const gmail = await getGmailClient();

  return listMessagesWithMetadata(gmail, {
    cacheKey: buildListCacheKey("label", {
      labelId,
      maxResults,
      searchQuery,
      pageToken,
    }),
    maxResults,
    labelIds: [labelId],
    ...(searchQuery?.trim() ? { q: searchQuery.trim() } : {}),
    ...(pageToken ? { pageToken } : {}),
    ...(known ? { known } : {}),
  });
}

/**
 * Star or unstar a message.
 */
export async function toggleStar(messageId: string, starred: boolean): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: starred
      ? { addLabelIds: ["STARRED"] }
      : { removeLabelIds: ["STARRED"] },
  }));
  await invalidateGmailCaches({ messageId });
}

/**
 * Star or unstar an entire thread.
 */
export async function toggleThreadStar(
  threadId: string,
  starred: boolean
): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: starred
      ? { addLabelIds: ["STARRED"] }
      : { removeLabelIds: ["STARRED"] },
  }));
  await invalidateGmailCaches({ threadId });
}

/**
 * Archive a message (remove INBOX label).
 */
export async function archiveMessage(messageId: string): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: { removeLabelIds: ["INBOX"] },
  }));
  await invalidateGmailCaches({ messageId });
}

/**
 * Archive an entire thread (remove INBOX label).
 */
export async function archiveThread(threadId: string): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: { removeLabelIds: ["INBOX"] },
  }));
  await invalidateGmailCaches({ threadId });
}

/**
 * Trash a message.
 */
export async function trashMessage(messageId: string): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.trash({ userId: "me", id: messageId }));
  await invalidateGmailCaches({ messageId });
}

/**
 * Trash an entire thread.
 */
export async function trashThread(threadId: string): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.trash({ userId: "me", id: threadId }));
  await invalidateGmailCaches({ threadId });
}

/**
 * Restore a trashed message.
 */
export async function untrashMessage(messageId: string): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.untrash({ userId: "me", id: messageId }));
  await invalidateGmailCaches({ messageId });
}

/**
 * Restore a trashed thread.
 */
export async function untrashThread(threadId: string): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.untrash({ userId: "me", id: threadId }));
  await invalidateGmailCaches({ threadId });
}

/**
 * Mark message as read or unread.
 */
export async function setReadStatus(messageId: string, read: boolean): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: read
      ? { removeLabelIds: ["UNREAD"] }
      : { addLabelIds: ["UNREAD"] },
  }));
  await invalidateGmailCaches({ messageId });
}

/**
 * Mark an entire thread as read or unread.
 */
export async function setThreadReadStatus(
  threadId: string,
  read: boolean
): Promise<void> {
  const gmail = await getGmailClient();
  await runGmailRequest(await requireActingUserId(), () => gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: read
      ? { removeLabelIds: ["UNREAD"] }
      : { addLabelIds: ["UNREAD"] },
  }));
  await invalidateGmailCaches({ threadId });
}

/**
 * Search messages using Gmail query syntax.
 */
export async function searchMessages(
  query: string,
  maxResults = 25
): Promise<InboxMessage[]> {
  const result = await listMessagesByFolder("all", maxResults, query);
  return result.messages;
}

// Paired with this process's caches. A cold instance gets a fresh baseline;
// another mailbox or server instance cannot advance this mailbox's cursor.
const mailboxHistoryIds = new Map<string, string>();
const pendingMailboxSyncs = new Map<string, Promise<string>>();

/** Capture the cursor before reading rows and invalidate only changed conversations.
 * A cached list carries its own cursor; never pair old rows with a newer cursor.
 */
export async function getMailboxHistoryId(): Promise<string> {
  const userId = await requireActingUserId();
  const pending = pendingMailboxSyncs.get(userId);
  if (pending) return pending;
  const sync = (async () => {
    const gmail = await getGmailClient();
    const response = await runGmailRequest(userId, () => gmail.users.getProfile({ userId: "me", fields: "historyId" }));
    const historyId = response.data.historyId;
    if (!historyId) throw new Error("Gmail did not return a mailbox history cursor");
    const previous = mailboxHistoryIds.get(userId);
    if (!previous) {
      await invalidateGmailCaches(undefined, true);
    } else if (previous !== historyId) {
      const changed = new Set<string>();
      let pageToken: string | undefined;
      let reset = false;
      try {
        for (let page = 0; page < 5; page++) {
          const result = await runGmailRequest(userId, () => gmail.users.history.list({
            userId: "me", startHistoryId: previous, maxResults: 500,
            ...(pageToken ? { pageToken } : {}),
          }));
          for (const record of result.data.history ?? []) {
            const messages = [
              ...(record.messages ?? []),
              ...(record.messagesAdded ?? []).flatMap(item => item.message ? [item.message] : []),
              ...(record.messagesDeleted ?? []).flatMap(item => item.message ? [item.message] : []),
              ...(record.labelsAdded ?? []).flatMap(item => item.message ? [item.message] : []),
              ...(record.labelsRemoved ?? []).flatMap(item => item.message ? [item.message] : []),
            ];
            for (const message of messages) {
              if (message.threadId) changed.add(message.threadId);
              else reset = true;
            }
          }
          pageToken = result.data.nextPageToken ?? undefined;
          if (!pageToken) break;
        }
        if (pageToken) reset = true; // Bound history work after long absences.
      } catch (error) {
        if (!isGoogleApiNotFound(error)) throw error;
        reset = true;
      }
      if (reset) await invalidateGmailCaches(undefined, true);
      else for (const threadId of changed) await invalidateGmailCaches({ threadId }, true);
    }
    if (mailboxHistoryIds.size >= 500 && !mailboxHistoryIds.has(userId)) {
      mailboxHistoryIds.delete(mailboxHistoryIds.keys().next().value!);
    }
    mailboxHistoryIds.set(userId, historyId);
    return historyId;
  })();
  pendingMailboxSyncs.set(userId, sync);
  try { return await sync; }
  finally { pendingMailboxSyncs.delete(userId); }
}

/** Only detect changes; a page of history is enough to decide whether to refresh.
 * Never advance past unconsumed history: changed results use a fresh list snapshot.
 */
async function hasHistorySince(historyId: string, only?: { labelId: string; historyTypes: string[] }): Promise<boolean> {
  const gmail = await getGmailClient();
  try {
    const response = await runGmailRequest(await requireActingUserId(), () => gmail.users.history.list({
      userId: "me", startHistoryId: historyId, ...only,
      // Gmail doesn't say whether filters apply before a page is cut, so a
      // filtered check reads a full page: a "more" token then means real volume.
      maxResults: only ? 500 : 1, fields: "history(id),nextPageToken",
    }));
    return Boolean(response.data.history?.length || response.data.nextPageToken);
  } catch (error) {
    if (isGoogleApiNotFound(error)) return true; // Expired history needs a fresh list.
    throw error;
  }
}

/** Any change: new mail, reads, archives, labels and draft saves. */
export function hasMailboxChanges(historyId: string): Promise<boolean> {
  return hasHistorySince(historyId);
}

/** Only new inbox mail. Motion's own draft saves, reads and archives are history
 * too, and must not turn the five-second check into a list reload.
 */
export function hasInboxArrivals(historyId: string): Promise<boolean> {
  return hasHistorySince(historyId, { labelId: "INBOX", historyTypes: ["messageAdded"] });
}
