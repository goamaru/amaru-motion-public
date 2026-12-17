/** Gmail may still have done the work: only its answer failed to arrive in time. */
export class GmailRequestTimeoutError extends Error {
  constructor() {
    super("Gmail didn't answer in time, so this may have gone through anyway. The list is refreshing to show where things stand.");
    this.name = "GmailRequestTimeoutError";
  }
}

/* A click that holds the screen while it waits needs a deadline: a reply lost
   between Vercel and the browser otherwise leaves it waiting for good. */
function withDeadline(send: (init: RequestInit) => Promise<Response>, init: RequestInit | undefined, timeoutMs: number) {
  const abort = new AbortController();
  init?.signal?.addEventListener("abort", () => abort.abort(init.signal?.reason), { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new GmailRequestTimeoutError());
    }, timeoutMs);
  });
  return Promise.race([send({ ...init, signal: abort.signal }), deadline]).finally(() => clearTimeout(timer));
}

/** Per-mailbox-view cooldown. Covers reads and triage, never local outbox cancellation. */
export function createGmailRequestGate() {
  let until = 0;
  const gate = {
    isCoolingDown: () => until > Date.now(),
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      if (until > Date.now()) {
        const retryAfterSeconds = Math.ceil((until - Date.now()) / 1000);
        return Response.json({ code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds,
          error: `Gmail is temporarily rate-limiting this mailbox. Wait ${retryAfterSeconds} seconds, then try again.`,
        }, { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } });
      }
      const response = await fetch(input, init);
      // Bulk actions can partially succeed (200) and still require a cooldown.
      const data = await response.clone().json().catch(() => null);
      if (response.status === 429 || data?.code === "GMAIL_QUOTA_EXCEEDED") {
        // The server already sized this wait from Gmail's deadline and its backoff.
        const seconds = Number(response.headers.get("Retry-After") ?? data?.retryAfterSeconds);
        until = Math.max(until, Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 10) * 1000);
      }
      return response;
    },
  };
  return {
    isCoolingDown: gate.isCoolingDown,
    fetch: (input: RequestInfo | URL, init?: RequestInit, options?: { timeoutMs?: number }) =>
      options?.timeoutMs
        ? withDeadline((bounded) => gate.fetch(input, bounded), init, options.timeoutMs)
        : gate.fetch(input, init),
  };
}
