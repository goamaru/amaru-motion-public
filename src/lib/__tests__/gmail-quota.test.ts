import { afterEach, describe, expect, it, vi } from "vitest";
import { GmailQuotaError, gmailRetryAfter, gmailQuotaResponse, runGmailRequest } from "../gmail-quota";
import { runBulkEmailAction } from "../email-bulk-actions";
import { createGmailRequestGate, GmailRequestTimeoutError } from "../gmail-request-gate";
const quota = { response: { status: 403, data: { error: { errors: [{ reason: "userRateLimitExceeded" }] } } } };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("Gmail quota recovery", () => {
  it("distinguishes throttling from permission and ordinary errors and honors Retry-After", () => {
    expect(gmailRetryAfter(quota)).toBe(10);
    expect(gmailRetryAfter({ response: { status: 429, headers: new Headers({ "Retry-After": "125" }) } })).toBe(125);
    expect(gmailRetryAfter({ response: { status: 403 }, message: "Insufficient permissions" })).toBeNull();
    expect(gmailRetryAfter(new Error("Network failed"))).toBeNull();
    const response = gmailQuotaResponse(quota)!;
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("10");
  });
  it("honors Gmail retry timestamps in the response body even without a header", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-08T01:00:00Z"));
    const error = { response: { status: 429, headers: new Headers({ "Retry-After": "60" }), data: { error: { message: "User-rate limit exceeded. Retry after 2026-10-08T01:45:00.000Z" } } } };
    expect(gmailRetryAfter(error)).toBe(2700);
    expect(gmailQuotaResponse(error)?.headers.get("Retry-After")).toBe("2700");
  });
  it("bounds concurrent Gmail calls to four across separate requests for a mailbox", async () => {
    let active = 0, peak = 0;
    await Promise.all(Array.from({ length: 25 }, () => runGmailRequest("concurrency", async () => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
    })));
    expect(peak).toBe(4);
  });
  it("blocks queued and later calls after quota failure, isolates mailboxes, and recovers after cooldown", async () => {
    vi.useFakeTimers();
    const call = vi.fn().mockRejectedValue(quota);
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => runGmailRequest("burst", call)));
    expect(call).toHaveBeenCalledTimes(4);
    expect(results.every(result => result.status === "rejected" && result.reason instanceof GmailQuotaError)).toBe(true);
    expect(await runGmailRequest("another-mailbox", async () => "ok")).toBe("ok");
    await expect(runGmailRequest("burst", call)).rejects.toMatchObject({ retryAfterSeconds: 10 });
    expect(call).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(runGmailRequest("burst", call)).rejects.toMatchObject({ retryAfterSeconds: 20 });
    await vi.advanceTimersByTimeAsync(20_000);
    call.mockResolvedValue("recovered");
    expect(await runGmailRequest("burst", call)).toBe("recovered");
  });
  it("lets Gmail's own deadline outlast the short backoff and logs which limit fired", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const limited = { response: { status: 429, headers: new Headers({ "Retry-After": "90" }), data: { error: { message: "Too many concurrent requests for user" } } } };
    await expect(runGmailRequest("deadline", () => Promise.reject(limited))).rejects.toMatchObject({ retryAfterSeconds: 90 });
    expect(warn).toHaveBeenCalledWith("[gmail] throttled", expect.objectContaining({ status: 429, message: "Too many concurrent requests for user", cooldownSeconds: 90 }));
    warn.mockRestore();
  });
  it("stops the remaining bulk targets at quota failure while reporting actual successes", async () => {
    const targets = Array.from({ length: 12 }, (_, i) => ({ messageId: `m${i}`, threadId: `t${i}` }));
    const perform = vi.fn(async (target: typeof targets[number]) => { if (target.threadId === "t1") throw quota; });
    const result = await runBulkEmailAction(targets, perform, 2);
    expect(perform).toHaveBeenCalledTimes(2);
    expect(result.succeeded).toEqual([targets[0]]);
    expect(result.failed.map(item => item.target)).toEqual(targets.slice(1));
  });
  it("the browser pauses reads and writes after partial bulk success, then permits an explicit retry", async () => {
    vi.useFakeTimers();
    const network = vi.fn().mockResolvedValueOnce(Response.json({ code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 90, succeededThreadIds: ["t1"] }))
      .mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", network);
    const gate = createGmailRequestGate();
    expect((await gate.fetch("/api/email/actions/bulk")).status).toBe(200);
    expect(gate.isCoolingDown()).toBe(true);
    expect((await gate.fetch("/api/email")).status).toBe(429);
    expect((await gate.fetch("/api/email/actions", { method: "POST" })).status).toBe(429);
    expect(network).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(90_000);
    expect((await gate.fetch("/api/email/actions", { method: "POST" })).status).toBe(200);
    expect(network).toHaveBeenCalledTimes(2);
  });
  it("the browser waits only as long as the server asks", async () => {
    vi.useFakeTimers();
    const network = vi.fn().mockResolvedValueOnce(Response.json({ code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 10 }, { status: 429, headers: { "Retry-After": "10" } }))
      .mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", network);
    const gate = createGmailRequestGate();
    expect((await gate.fetch("/api/email")).status).toBe(429);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(gate.isCoolingDown()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await gate.fetch("/api/email")).status).toBe(200);
  });
  it("gives up on an answer that never reaches the browser instead of waiting forever", async () => {
    vi.useFakeTimers();
    // The server finished; its reply was lost on the way back and the fetch never settles.
    const network = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", network);
    const gate = createGmailRequestGate();
    const request = gate.fetch("/api/email/actions", { method: "POST" }, { timeoutMs: 15_000 });
    const outcome = expect(request).rejects.toBeInstanceOf(GmailRequestTimeoutError);
    await vi.advanceTimersByTimeAsync(15_000);
    await outcome;
    expect(network.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(gate.isCoolingDown()).toBe(false);
  });
});
