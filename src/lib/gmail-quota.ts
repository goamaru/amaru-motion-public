/** Gmail quota protection shared by requests for one mailbox in this process.
 * Never retry mutations automatically: an interrupted response may have committed.
 * The browser also honors Retry-After, including across server instance changes.
 */
export const GMAIL_QUOTA_CODE = "GMAIL_QUOTA_EXCEEDED";
// A deadline Gmail names is always honored. Without one (concurrent-request or
// burst throttling clears in seconds), back off 10/20/40… seconds up to five
// minutes rather than locking the mailbox, Send included, for a minute or more.
const GMAIL_BACKOFF_BASE_SECONDS = 10;
const GMAIL_BACKOFF_MAX_SECONDS = 300;
export class GmailQuotaError extends Error {
  readonly code = GMAIL_QUOTA_CODE;
  constructor(readonly retryAfterSeconds: number) {
    super(`Gmail is temporarily rate-limiting this mailbox. Wait ${retryAfterSeconds} seconds, then try again. Unfinished changes have not been confirmed.`);
    this.name = "GmailQuotaError";
  }
}

type GmailApiError = { code?: unknown; response?: { status?: number; headers?: Headers | Record<string, unknown>; data?: { error?: { message?: string; errors?: Array<{ reason?: string }> } } }; message?: string };

/** Gmail's own account of a throttle, or null for any other failure. */
function gmailThrottle(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const e = error as GmailApiError;
  const status = Number(e.response?.status ?? e.code);
  const detail = e.response?.data?.error;
  const reasons = detail?.errors?.map(item => item.reason) ?? [];
  const message = detail?.message ?? e.message ?? "";
  const quota = status === 429 || (status === 403 && (
    reasons.some(reason => reason === "rateLimitExceeded" || reason === "userRateLimitExceeded") ||
    /quota exceeded|user rate limit exceeded|rate limit exceeded/i.test(message)
  ));
  return quota ? { e, status, reasons, message } : null;
}

export function gmailRetryAfter(error: unknown): number | null {
  if (error instanceof GmailQuotaError) return error.retryAfterSeconds;
  const throttle = gmailThrottle(error);
  if (!throttle) return null;
  const { e, message } = throttle;
  const headers = e.response?.headers;
  const raw = headers && typeof (headers as Headers).get === "function"
    ? (headers as Headers).get("retry-after") : (headers as Record<string, unknown> | undefined)?.["retry-after"];
  const seconds = Number(raw);
  const parsed = typeof raw === "string" ? Date.parse(raw) : NaN;
  // Gmail can put its retry deadline in the error message without a header.
  // Honor the later provider deadline; a fixed minute can otherwise hit a
  // mailbox download/daily limit repeatedly for hours.
  const retryDate = /retry after\s+(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i.exec(message)?.[1];
  const messageDeadline = retryDate ? Date.parse(retryDate) : NaN;
  return Math.max(GMAIL_BACKOFF_BASE_SECONDS,
    Number.isFinite(seconds) ? seconds : Number.isFinite(parsed) ? Math.ceil((parsed - Date.now()) / 1000) : 0,
    Number.isFinite(messageDeadline) ? Math.ceil((messageDeadline - Date.now()) / 1000) : 0,
  );
}

type MailboxQueue = { active: number; waiters: Array<() => void>; until: number; failures: number };
const mailboxes = new Map<string, MailboxQueue>();
export async function runGmailRequest<T>(mailbox: string, request: () => Promise<T>): Promise<T> {
  let state = mailboxes.get(mailbox);
  if (!state) {
    // Do not evict queues/cooldowns which are still protecting active requests.
    if (mailboxes.size >= 500) for (const [key, value] of mailboxes) {
      if (!value.active && !value.waiters.length && value.until <= Date.now()) mailboxes.delete(key);
      if (mailboxes.size < 500) break;
    }
    state = { active: 0, waiters: [], until: 0, failures: 0 };
    mailboxes.set(mailbox, state);
  }
  if (state.active >= 4) await new Promise<void>(resolve => state.waiters.push(resolve));
  else state.active++;
  try {
    if (state.until > Date.now()) throw new GmailQuotaError(Math.ceil((state.until - Date.now()) / 1000));
    try {
      const result = await request();
      if (state.until <= Date.now()) state.failures = 0;
      return result;
    } catch (error) {
      const retry = gmailRetryAfter(error);
      if (retry === null) throw error;
      const delay = state.until > Date.now()
        ? Math.max(retry, Math.ceil((state.until - Date.now()) / 1000))
        : Math.max(retry, Math.min(GMAIL_BACKOFF_MAX_SECONDS, GMAIL_BACKOFF_BASE_SECONDS * 2 ** state.failures));
      // Concurrent failures in a single burst count as one backoff step.
      if (state.until <= Date.now()) state.failures++;
      state.until = Math.max(state.until, Date.now() + delay * 1000);
      const cooldownSeconds = Math.ceil((state.until - Date.now()) / 1000);
      // Which Gmail limit fired (concurrency, per-user rate, bandwidth) decides
      // the remedy, so keep Gmail's own words.
      const throttle = gmailThrottle(error);
      console.warn("[gmail] throttled", {
        status: throttle?.status,
        reasons: throttle?.reasons,
        message: throttle?.message.slice(0, 200),
        cooldownSeconds,
      });
      throw new GmailQuotaError(cooldownSeconds);
    }
  } finally {
    const next = state.waiters.shift();
    if (next) next();
    else state.active--;
  }
}

export function gmailQuotaResponse(error: unknown): Response | null {
  const retryAfterSeconds = gmailRetryAfter(error);
  if (retryAfterSeconds === null) return null;
  return Response.json({ error: new GmailQuotaError(retryAfterSeconds).message, code: GMAIL_QUOTA_CODE, retryAfterSeconds }, {
    status: 429, headers: { "Retry-After": String(retryAfterSeconds), "Cache-Control": "no-store" },
  });
}
