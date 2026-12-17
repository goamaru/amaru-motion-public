import { query, queryOne } from "./db";
import {
  deserializeEmailAttachments,
  serializeEmailAttachments,
  toSerializedAttachmentMetadata,
  type EmailAttachment,
} from "./email-attachments";
import { normalizeAddressHeader } from "./email-addresses";
import { ensureHtmlEmailBody } from "./email-format";
import { sendEmail, type EmailMode } from "./google-gmail";
import { rememberEmailRecipients } from "./email-contacts";
import { recordSentInCrm } from "./email-crm";
import { requireActingUserId, runAsUser } from "./acting-user";
import { schemaSetup } from "./schema-setup";
import type { EmailOutboxItem, EmailOutboxStatus } from "./types";
export type { EmailOutboxItem, EmailOutboxStatus } from "./types";

const DEFAULT_SEND_DELAY_SECONDS = 60;
const MAX_PROCESS_BATCH = 10;
const MAX_RETRY_ATTEMPTS = 8;
const RETRY_BACKOFF_BASE_MS = 60_000;
const RETRY_BACKOFF_CAP_MS = 4 * 60 * 60 * 1_000;

function computeBackoffMs(attempts: number): number {
  const exp = Math.min(attempts, 20);
  const delay = RETRY_BACKOFF_BASE_MS * 2 ** exp;
  return Math.min(delay, RETRY_BACKOFF_CAP_MS);
}

const ensureTable = schemaSetup(
  {
    relations: [
      "email_outbox",
      "idx_email_outbox_user_status",
      "idx_email_outbox_status_send_at",
      "idx_email_outbox_status_next_retry",
      "idx_email_outbox_created_at",
    ],
    columns: {
      email_outbox: ["html_body", "attachments_json", "next_retry_at", "user_id", "bcc"],
    },
  },
  createTable
);

async function createTable(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS email_outbox (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      to_address TEXT NOT NULL,
      cc TEXT,
      bcc TEXT,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      thread_id TEXT,
      in_reply_to TEXT,
      references_header TEXT,
      mode TEXT NOT NULL DEFAULT 'new'
        CHECK (mode IN ('new', 'reply', 'reply-all', 'forward')),
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'sending', 'sent', 'cancelled', 'failed')),
      send_at TIMESTAMPTZ NOT NULL,
      attempts INT NOT NULL DEFAULT 0,
      last_error TEXT,
      gmail_message_id TEXT,
      gmail_thread_id TEXT,
      sent_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS html_body TEXT
  `);

  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS attachments_json JSONB
  `);

  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ
  `);

  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS user_id TEXT
  `);
  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS bcc TEXT
  `);

  /* Queued before mail had an owner. Only safe to claim when exactly one
     account exists — sending someone else's drafted message from the wrong
     mailbox is unrecoverable in a way a stuck row is not. */
  await query(`
    UPDATE email_outbox
    SET user_id = (SELECT id FROM users LIMIT 1)
    WHERE user_id IS NULL
      AND status IN ('queued', 'sending', 'failed')
      AND (SELECT COUNT(*) FROM users) = 1
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_outbox_user_status
      ON email_outbox(user_id, status, send_at)
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_outbox_status_send_at
      ON email_outbox(status, send_at)
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_outbox_status_next_retry
      ON email_outbox(status, next_retry_at)
      WHERE status = 'queued'
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_outbox_created_at
      ON email_outbox(created_at DESC)
  `);
}

interface EmailOutboxRow {
  id: string;
  /** Null only for rows queued before mail was owned; those are never sent. */
  user_id: string | null;
  to_address: string;
  cc: string | null;
  bcc: string | null;
  subject: string;
  body: string;
  html_body: string | null;
  attachments_json: unknown;
  thread_id: string | null;
  in_reply_to: string | null;
  references_header: string | null;
  mode: EmailMode;
  status: EmailOutboxStatus;
  send_at: string;
  attempts: number;
  last_error: string | null;
  next_retry_at: string | null;
  gmail_message_id: string | null;
  gmail_thread_id: string | null;
  sent_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface QueueEmailInput {
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  attachments?: EmailAttachment[];
  cc?: string;
  bcc?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  mode?: EmailMode;
  delaySeconds?: number;
  /** Absolute ISO-8601 delivery time. Takes precedence over the undo delay. */
  sendAt?: string;
}

/** Past this, a waiting reply's body stays out of Outbox listings: a forwarded
 * newsletter would otherwise weigh down every listing until it goes. */
const MAX_LISTED_BODY_CHARS = 300_000;

function toItem(row: EmailOutboxRow): EmailOutboxItem {
  return {
    id: row.id,
    to: row.to_address,
    cc: row.cc,
    subject: row.subject,
    // Only a reply is drawn in a conversation while it waits.
    htmlBody:
      row.thread_id && row.html_body && row.html_body.length <= MAX_LISTED_BODY_CHARS
        ? row.html_body
        : null,
    attachments: toSerializedAttachmentMetadata(row.attachments_json),
    status: row.status,
    threadId: row.thread_id,
    sendAt: row.send_at,
    attempts: row.attempts,
    lastError: row.last_error,
    nextRetryAt: row.next_retry_at,
    sentAt: row.sent_at,
    gmailMessageId: row.gmail_message_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Failed to send email";
}

async function finalizeSent(
  id: string,
  gmailMessageId: string,
  gmailThreadId: string
): Promise<EmailOutboxItem> {
  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'sent',
         gmail_message_id = $2,
         gmail_thread_id = $3,
         sent_at = NOW(),
         updated_at = NOW(),
         last_error = NULL
     WHERE id = $1
     RETURNING *`,
    [id, gmailMessageId, gmailThreadId]
  );

  if (!row) {
    throw new Error("Scheduled email disappeared while finalizing send");
  }

  return toItem(row);
}

async function finalizeFailure(id: string, error: unknown): Promise<EmailOutboxItem> {
  const message = getErrorMessage(error);

  const current = await queryOne<{ attempts: number }>(
    `SELECT attempts FROM email_outbox WHERE id = $1`,
    [id]
  );
  if (!current) {
    throw new Error("Scheduled email disappeared while recording failure");
  }

  const shouldRetry = current.attempts < MAX_RETRY_ATTEMPTS;

  if (shouldRetry) {
    const backoffMs = computeBackoffMs(current.attempts);
    const row = await queryOne<EmailOutboxRow>(
      `UPDATE email_outbox
       SET status = 'queued',
           last_error = $2,
           next_retry_at = NOW() + ($3 * INTERVAL '1 millisecond'),
           send_at = NOW() + ($3 * INTERVAL '1 millisecond'),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, message, backoffMs]
    );
    if (!row) {
      throw new Error("Scheduled email disappeared while scheduling retry");
    }
    return toItem(row);
  }

  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'failed',
         last_error = $2,
         next_retry_at = NULL,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id, message]
  );
  if (!row) {
    throw new Error("Scheduled email disappeared while recording failure");
  }
  return toItem(row);
}

/**
 * Send one queued message from the mailbox that composed it.
 *
 * The queue is drained for every user at once, so the sender cannot be
 * inferred from whoever is signed in — a message queued by one person would
 * otherwise go out from another's account. `runAsUser` carries the owner
 * through to the Gmail client, and a row without one is never sent at all.
 */
async function deliverRow(row: EmailOutboxRow): Promise<EmailOutboxItem> {
  const ownerId = row.user_id?.trim();
  if (!ownerId) {
    return finalizeFailure(
      row.id,
      new Error(
        "This message was queued before Motion recorded which account sends it. Set email_outbox.user_id for this row, then retry."
      )
    );
  }

  try {
    const result = await runAsUser(ownerId, () =>
      sendEmail({
        to: row.to_address,
        subject: row.subject,
        body: row.body,
        htmlBody: row.html_body ?? undefined,
        attachments: deserializeEmailAttachments(row.attachments_json),
        cc: row.cc ?? undefined,
        bcc: row.bcc ?? undefined,
        threadId: row.thread_id ?? undefined,
        inReplyTo: row.in_reply_to ?? undefined,
        references: row.references_header ?? undefined,
        mode: row.mode,
      })
    );

    try {
      await runAsUser(ownerId, () => rememberEmailRecipients([row.to_address, row.cc, row.bcc]));
    } catch (contactError) {
      console.error("[email-outbox] Failed to save recipients:", contactError);
    }

    const sent = await finalizeSent(row.id, result.id, result.threadId);
    // The CRM hears about it now, not at its next sync. This never throws.
    await runAsUser(ownerId, () =>
      recordSentInCrm({
        threadId: result.threadId,
        messageId: result.id,
        mode: row.mode,
      })
    );
    return sent;
  } catch (error) {
    return finalizeFailure(row.id, error);
  }
}

export async function queueEmail(input: QueueEmailInput): Promise<EmailOutboxItem> {
  await ensureTable();

  const normalizedTo = normalizeAddressHeader(input.to);
  const normalizedCc = input.cc ? normalizeAddressHeader(input.cc) : "";
  const normalizedBcc = input.bcc ? normalizeAddressHeader(input.bcc) : "";

  const requestedSendAt = input.sendAt?.trim();
  if (requestedSendAt) {
    const sendAtMs = Date.parse(requestedSendAt);
    if (!Number.isFinite(sendAtMs) || sendAtMs <= Date.now()) {
      throw new Error("Scheduled send time must be in the future.");
    }
  }
  const delaySeconds = Math.max(
    0,
    Math.floor(input.delaySeconds ?? DEFAULT_SEND_DELAY_SECONDS)
  );
  const serializedAttachments = serializeEmailAttachments(input.attachments);

  const userId = await requireActingUserId();
  const row = await queryOne<EmailOutboxRow>(
    `INSERT INTO email_outbox (
       user_id,
       to_address,
       cc,
       bcc,
       subject,
       body,
       html_body,
       attachments_json,
       thread_id,
       in_reply_to,
       references_header,
       mode,
       send_at
     )
     VALUES (
       $1,
       $2,
       $3,
       $4,
       $5,
       $6,
       $7,
       $8::jsonb,
       $9,
       $10,
       $11,
       $12,
       COALESCE($13::timestamptz, NOW() + ($14 * INTERVAL '1 second'))
     )
     RETURNING *`,
    [
      userId,
      normalizedTo,
      normalizedCc || null,
      normalizedBcc || null,
      input.subject.trim(),
      input.body.trim(),
      ensureHtmlEmailBody(input.htmlBody?.trim() || input.body) || null,
      serializedAttachments ? JSON.stringify(serializedAttachments) : null,
      input.threadId?.trim() || null,
      input.inReplyTo?.trim() || null,
      input.references?.trim() || null,
      input.mode ?? "new",
      requestedSendAt || null,
      delaySeconds,
    ]
  );

  if (!row) {
    throw new Error("Failed to queue email");
  }

  return toItem(row);
}

export async function listEmailOutboxItems(): Promise<EmailOutboxItem[]> {
  await ensureTable();

  const userId = await requireActingUserId();
  const rows = await query<EmailOutboxRow>(
    `SELECT *
     FROM email_outbox
     WHERE user_id = $1
       AND status IN ('queued', 'sending', 'failed')
     ORDER BY
       CASE status
         WHEN 'failed' THEN 2
         WHEN 'sending' THEN 1
         ELSE 0
       END,
       send_at ASC,
       created_at ASC
     LIMIT 25`,
    [userId]
  );

  return rows.map(toItem);
}

/**
 * Cancel a waiting email, and say how it stands: "cancelled" — now, or by an
 * earlier ask whose answer was lost — or "sending"/"sent" when it has already
 * gone to Gmail. Asking twice answers the same, so a screen that lost the
 * first answer can ask again rather than guess. Null when there is no such
 * email in this mailbox.
 */
export async function cancelEmailOutboxItem(id: string): Promise<EmailOutboxItem | null> {
  await ensureTable();

  const userId = await requireActingUserId();
  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'cancelled',
         cancelled_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
       AND user_id = $2
       AND status IN ('queued', 'failed')
     RETURNING *`,
    [id, userId]
  );
  if (row) return toItem(row);

  const current = await queryOne<EmailOutboxRow>(
    `SELECT * FROM email_outbox WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  return current ? toItem(current) : null;
}

async function claimOutboxItem(id: string): Promise<EmailOutboxRow | null> {
  const userId = await requireActingUserId();
  return queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'sending',
         attempts = attempts + 1,
         updated_at = NOW(),
         send_at = NOW(),
         next_retry_at = NULL,
         last_error = NULL
     WHERE id = $1
       AND user_id = $2
       AND status IN ('queued', 'failed')
     RETURNING *`,
    [id, userId]
  );
}

export async function sendEmailOutboxItemNow(id: string): Promise<EmailOutboxItem | null> {
  await ensureTable();
  const row = await claimOutboxItem(id);
  if (!row) return null;
  return deliverRow(row);
}

export async function retryEmailOutboxItem(id: string): Promise<EmailOutboxItem | null> {
  await ensureTable();

  const userId = await requireActingUserId();
  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'queued',
         next_retry_at = NULL,
         send_at = NOW(),
         last_error = NULL,
         updated_at = NOW()
     WHERE id = $1
       AND user_id = $2
       AND status IN ('queued', 'failed')
     RETURNING *`,
    [id, userId]
  );

  return row ? toItem(row) : null;
}

/**
 * Take ownership of due messages.
 *
 * `FOR UPDATE SKIP LOCKED` is what makes it safe for the cron worker and an
 * open browser to run at once: each row is handed to exactly one of them.
 * Naming an owner limits the drain to that mailbox; the scheduled worker
 * names none, because it exists to drain everyone's.
 */
async function claimDueOutboxItems(
  limit: number,
  ownerId?: string
): Promise<EmailOutboxRow[]> {
  return query<EmailOutboxRow>(
    `WITH due AS (
       SELECT id
       FROM email_outbox
       WHERE status = 'queued'
         AND send_at <= NOW()
         AND (next_retry_at IS NULL OR next_retry_at <= NOW())
         ${ownerId ? "AND user_id = $2" : ""}
       ORDER BY send_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE email_outbox
     SET status = 'sending',
         attempts = attempts + 1,
         updated_at = NOW(),
         last_error = NULL,
         next_retry_at = NULL
     WHERE id IN (SELECT id FROM due)
     RETURNING *`,
    ownerId ? [limit, ownerId] : [limit]
  );
}

/** How long a message may sit in 'sending' before it is treated as stranded. */
const STALLED_SEND_MS = 10 * 60_000;

/**
 * Recover messages stranded by a worker that stopped mid-send.
 *
 * A claimed row is marked 'sending', and the claim only ever looks at
 * 'queued' rows — so an interrupted send leaves a message no worker will
 * ever pick up again, invisible and permanently stuck.
 *
 * These are surfaced as failures rather than re-queued. The interruption may
 * have happened after Gmail already accepted the message, and email has no
 * undo: a duplicate reaches the recipient and cannot be recalled, while a
 * failure the sender can see is one they can resolve. The message says what
 * to check before retrying.
 *
 * Returns how many messages were recovered.
 */
export async function reclaimStalledOutboxItems(
  staleAfterMs = STALLED_SEND_MS
): Promise<number> {
  await ensureTable();

  const rows = await query<{ id: string }>(
    `UPDATE email_outbox
     SET status = 'failed',
         last_error = $1,
         next_retry_at = NULL,
         updated_at = NOW()
     WHERE status = 'sending'
       AND updated_at < NOW() - ($2 * INTERVAL '1 millisecond')
     RETURNING id`,
    [
      "Sending was interrupted before Motion could confirm the result. Check your Gmail Sent folder before retrying — the message may already have gone out.",
      staleAfterMs,
    ]
  );

  if (rows.length > 0) {
    console.warn(
      `[email-outbox] Recovered ${rows.length} message(s) stranded mid-send; each needs a Sent-folder check before retry.`
    );
  }

  return rows.length;
}

export async function processDueEmailOutboxItems(
  options: { limit?: number; ownerId?: string } = {}
): Promise<{
  processed: number;
  items: EmailOutboxItem[];
}> {
  await ensureTable();

  const limit = Math.max(1, Math.min(options.limit ?? MAX_PROCESS_BATCH, MAX_PROCESS_BATCH));
  const rows = await claimDueOutboxItems(limit, options.ownerId);
  const items: EmailOutboxItem[] = [];

  for (const row of rows) {
    items.push(await deliverRow(row));
  }

  return {
    processed: items.length,
    items,
  };
}
