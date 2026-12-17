import { setTimeout as delay } from "node:timers/promises";
import { requireActingUserId } from "@/lib/acting-user";
import {
  GmailQuotaError,
  gmailRetryAfter,
  runGmailRequest,
} from "@/lib/gmail-quota";
import { withCrmTransaction } from "../store/transaction";

// Background CRM reads share one slot per second across functions for this
// owner, leaving quota headroom for the interactive mailbox. No network or
// waiting takes place inside a database transaction. The one thing the sync
// changes in the mailbox, moving a blocked sender's email to Spam, takes its
// turn here too.
export const CRM_GMAIL_INTERVAL_MS = 1000;
const CRM_GMAIL_MIN_COOLDOWN_SECONDS = 60;
export async function reserveGmailRead(): Promise<number> {
  return withCrmTransaction(async (c, u) => {
    await c.query(
      "INSERT INTO crm_sync_state(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING",
      [u],
    );
    const state = (
      await c.query<{ retry_ms: number; wait_ms: number }>(
        "SELECT GREATEST(0,EXTRACT(EPOCH FROM (gmail_retry_after-clock_timestamp()))*1000)::float8 AS retry_ms,GREATEST(0,EXTRACT(EPOCH FROM (gmail_next_request_at-clock_timestamp()))*1000)::float8 AS wait_ms FROM crm_sync_state WHERE user_id=$1 FOR UPDATE",
        [u],
      )
    ).rows[0];
    if (state.retry_ms > 0)
      throw new GmailQuotaError(Math.ceil(state.retry_ms / 1000));
    await c.query(
      "UPDATE crm_sync_state SET gmail_next_request_at=GREATEST(clock_timestamp(),gmail_next_request_at)+$2*interval '1 millisecond' WHERE user_id=$1",
      [u, CRM_GMAIL_INTERVAL_MS],
    );
    return Math.ceil(state.wait_ms);
  });
}
export async function checkGmailCooldown(): Promise<void> {
  await withCrmTransaction(async (c, u) => {
    const row = (
      await c.query<{ seconds: number }>(
        "SELECT GREATEST(0,EXTRACT(EPOCH FROM (gmail_retry_after-clock_timestamp())))::float8 AS seconds FROM crm_sync_state WHERE user_id=$1",
        [u],
      )
    ).rows[0];
    if (row?.seconds > 0) throw new GmailQuotaError(Math.ceil(row.seconds));
  });
}
export async function recordGmailCooldown(seconds: number): Promise<void> {
  await withCrmTransaction((c, u) =>
    c.query(
      "INSERT INTO crm_sync_state(user_id,gmail_retry_after) VALUES($1,clock_timestamp()+$2*interval '1 second') ON CONFLICT(user_id) DO UPDATE SET gmail_retry_after=GREATEST(crm_sync_state.gmail_retry_after,EXCLUDED.gmail_retry_after)",
      [u, seconds],
    ),
  );
}
export async function runCrmGmailRead<T>(
  signal: AbortSignal,
  request: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const wait = await reserveGmailRead();
  if (wait > 0) await delay(wait, undefined, { signal });
  signal.throwIfAborted();
  // A concurrent worker may have hit quota while this request waited its turn.
  await checkGmailCooldown();
  const user = await requireActingUserId();
  try {
    return await runGmailRequest(user, () => {
      signal.throwIfAborted();
      return request();
    });
  } catch (error) {
    const retry = gmailRetryAfter(error);
    if (retry === null) throw error;
    // Interactive mail retries within seconds; background reads stay out of
    // its way for at least a minute.
    const cooldown = Math.max(CRM_GMAIL_MIN_COOLDOWN_SECONDS, retry);
    await recordGmailCooldown(cooldown);
    throw new GmailQuotaError(cooldown);
  }
}
