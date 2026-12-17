import { gmailRetryAfter } from "@/lib/gmail-quota";
import { normalizeEmail } from "./identity";
import { ingestThreadMessages } from "./store/ingest";
import { withCrmRead, withCrmTransaction } from "./store/transaction";
import type { SourceMessage } from "./sync/contracts";
import { crmGmailThread } from "./sync/google";
import { errorForLog } from "@/lib/log-error";

export interface SentEmail {
  threadId: string;
  /** Gmail's id for the message just sent. */
  messageId: string;
  mode: "new" | "reply" | "reply-all" | "forward";
}
export type SentEmailResult =
  | { status: "off" }
  | {
      /** "deferred": Gmail could not be read, so the email itself arrives
       * with the regular sync. */
      status: "saved" | "deferred";
      /** A reply now waits on the other person, with a reminder. */
      confirmed: boolean;
      conversationId: string | null;
    };

/**
 * An email just left Motion: record its thread in the CRM now, instead of at
 * the next five-minute sync. A reply also confirms that the user is waiting
 * on an answer, so the conversation shows its reminder at once rather than
 * "Needs review" while the sorter catches up. Runs under the owner's write
 * lock, never the sync lease, and reads Gmail through the CRM's allowance.
 */
export async function recordSentEmail(
  sent: SentEmail,
  deps: {
    thread?: (id: string, signal: AbortSignal) => Promise<SourceMessage[]>;
    signal?: AbortSignal;
  } = {},
): Promise<SentEmailResult> {
  const on = await withCrmRead(
    async (c, u) =>
      (
        await c.query<{ on: boolean }>(
          "SELECT sync_enabled AND test_drive_done_at IS NOT NULL AS on FROM crm_settings WHERE user_id=$1",
          [u],
        )
      ).rows[0]?.on ?? false,
  );
  if (!on) return { status: "off" };
  let messages: SourceMessage[] = [];
  try {
    messages = await (deps.thread ?? crmGmailThread)(
      sent.threadId,
      deps.signal ?? AbortSignal.timeout(20000),
    );
  } catch (error) {
    // Gmail is busy or unreachable; the regular sync records the email.
    if (gmailRetryAfter(error) === null)
      console.warn("[crm] Could not read a thread sent from Motion:", errorForLog(error));
  }
  const reply = sent.mode === "reply" || sent.mode === "reply-all";
  const conversationId = await withCrmTransaction(async (c, u) => {
    if (messages.length) {
      const self = (
        await c.query<{ email: string | null }>(
          "SELECT email FROM public.users WHERE id=$1",
          [u],
        )
      ).rows[0]?.email;
      const own = self ? normalizeEmail(self) : null;
      await ingestThreadMessages(c, u, null, messages, own ? [own] : []);
    }
    if (!reply)
      return (
        (
          await c.query<{ id: string }>(
            "SELECT id FROM crm_conversations WHERE user_id=$1 AND channel='email' AND external_id=$2",
            [u, sent.threadId],
          )
        ).rows[0]?.id ?? null
      );
    // Gmail's own time for the reply when it was read, else now. A reply
    // reopens a conversation closed before it and replaces an older snooze.
    // A reply to a filtered pitch shows it at once, even before Gmail can
    // be read (once it's read, ingest has done this already), and sends it
    // back to the sorter as new mail would.
    const confirmed = await c.query<{ id: string }>(
      `WITH reply AS (SELECT COALESCE((SELECT sent_at FROM crm_messages WHERE user_id=$1 AND channel='email' AND external_id=$3),now()) AS at)
 UPDATE crm_conversations x SET reply_confirmed_at=GREATEST(COALESCE(x.reply_confirmed_at,reply.at),reply.at),
 pitch=CASE WHEN x.pitch='filtered' THEN NULL ELSE x.pitch END,hidden=CASE WHEN x.pitch='filtered' THEN x.hidden_by_user ELSE x.hidden END,is_business=CASE WHEN x.pitch='filtered' THEN NULL ELSE x.is_business END,
 ai_status=CASE WHEN x.pitch='filtered' THEN 'pending' ELSE x.ai_status END,ai_attempts=CASE WHEN x.pitch='filtered' THEN 0 ELSE x.ai_attempts END,ai_next_attempt_at=CASE WHEN x.pitch='filtered' THEN NULL ELSE x.ai_next_attempt_at END,
 closed_at=CASE WHEN x.closed_at<reply.at THEN NULL ELSE x.closed_at END,closed_reason=CASE WHEN x.closed_at<reply.at THEN NULL ELSE x.closed_reason END,
 snoozed_until=CASE WHEN x.snoozed_at IS NULL OR x.snoozed_at<reply.at THEN NULL ELSE x.snoozed_until END,snoozed_at=CASE WHEN x.snoozed_at<reply.at THEN NULL ELSE x.snoozed_at END,
 revision=x.revision+1,updated_at=now() FROM reply WHERE x.user_id=$1 AND x.channel='email' AND x.external_id=$2 AND x.archived_at IS NULL RETURNING x.id`,
      [u, sent.threadId, sent.messageId],
    );
    const id = confirmed.rows[0]?.id ?? null;
    if (id)
      // The reply answers any reach-out planned before it, as a synced one would.
      await c.query(
        "UPDATE crm_followup_actions a SET status='done',completed_at=now() FROM crm_conversations x WHERE a.user_id=$1 AND a.conversation_id=$2 AND a.status='open' AND x.user_id=a.user_id AND x.id=a.conversation_id AND a.created_at<x.reply_confirmed_at",
        [u, id],
      );
    return id;
  });
  return {
    status: messages.length ? "saved" : "deferred",
    confirmed: reply && conversationId !== null,
    conversationId,
  };
}
