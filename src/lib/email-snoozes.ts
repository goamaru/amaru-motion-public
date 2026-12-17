import { query, queryOne } from "./db";
import { requireActingUserId } from "./acting-user";
import { schemaSetup } from "./schema-setup";

interface EmailSnoozeRow {
  thread_id: string;
  message_id: string;
  subject: string;
  snooze_until: string;
  created_at: string;
  updated_at: string;
}

export interface EmailSnooze {
  threadId: string;
  messageId: string;
  subject: string;
  snoozeUntil: string;
  createdAt: string;
  updatedAt: string;
}

function toItem(row: EmailSnoozeRow): EmailSnooze {
  return {
    threadId: row.thread_id,
    messageId: row.message_id,
    subject: row.subject,
    snoozeUntil: row.snooze_until,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/* The old single-column primary key needs no check of its own: the setup
   drops it before it builds email_snoozes_user_thread_key. */
const ensureTable = schemaSetup(
  {
    relations: ["email_snoozes", "email_snoozes_user_thread_key", "idx_email_snoozes_until"],
    columns: { email_snoozes: ["user_id"] },
  },
  createTable
);

async function createTable(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS email_snoozes (
      thread_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      snooze_until TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    ALTER TABLE email_snoozes
    ADD COLUMN IF NOT EXISTS user_id TEXT
  `);

  /* Rows written before snoozes were owned. Claiming them is only safe when
     there is exactly one account to claim them for — with several, handing a
     stranger's snoozed mail to the wrong person is far worse than leaving the
     row dormant, so it stays unowned and visible to nobody. */
  await query(`
    UPDATE email_snoozes
    SET user_id = (SELECT id FROM users LIMIT 1)
    WHERE user_id IS NULL
      AND (SELECT COUNT(*) FROM users) = 1
  `);

  const orphaned = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM email_snoozes WHERE user_id IS NULL`
  );
  if (Number(orphaned[0]?.count ?? "0") > 0) {
    console.warn(
      `[email-snoozes] ${orphaned[0]?.count} snooze row(s) predate per-user ownership and could not be attributed automatically. Assign email_snoozes.user_id manually to restore them.`
    );
  }

  /* thread_id alone was the primary key, so two people snoozing the same Gmail
     thread would overwrite each other. Ownership belongs in the key.
     A unique index rather than a primary key, because a primary key demands
     NOT NULL and would refuse to build while any pre-ownership row is still
     unattributed. */
  await query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'email_snoozes_pkey'
          AND conrelid = 'email_snoozes'::regclass
          AND array_length(conkey, 1) = 1
      ) THEN
        ALTER TABLE email_snoozes DROP CONSTRAINT email_snoozes_pkey;
      END IF;
    END
    $$
  `);

  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS email_snoozes_user_thread_key
      ON email_snoozes(user_id, thread_id)
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_snoozes_until
      ON email_snoozes(snooze_until)
  `);
}

export async function getEmailSnooze(threadId: string): Promise<EmailSnooze | null> {
  await ensureTable();
  const userId = await requireActingUserId();
  const row = await queryOne<EmailSnoozeRow>(
    `SELECT *
     FROM email_snoozes
     WHERE user_id = $1
       AND thread_id = $2`,
    [userId, threadId]
  );

  return row ? toItem(row) : null;
}

export async function listActiveEmailSnoozes(nowIso = new Date().toISOString()): Promise<EmailSnooze[]> {
  await ensureTable();
  const userId = await requireActingUserId();
  const rows = await query<EmailSnoozeRow>(
    `SELECT *
     FROM email_snoozes
     WHERE user_id = $1
       AND snooze_until > $2
     ORDER BY snooze_until ASC`,
    [userId, nowIso]
  );

  return rows.map(toItem);
}

export async function listDueEmailSnoozes(nowIso = new Date().toISOString()): Promise<EmailSnooze[]> {
  await ensureTable();
  const userId = await requireActingUserId();
  const rows = await query<EmailSnoozeRow>(
    `SELECT *
     FROM email_snoozes
     WHERE user_id = $1
       AND snooze_until <= $2
     ORDER BY snooze_until ASC`,
    [userId, nowIso]
  );

  return rows.map(toItem);
}

export async function upsertEmailSnooze(input: {
  threadId: string;
  messageId: string;
  subject: string;
  snoozeUntil: string;
}): Promise<EmailSnooze> {
  await ensureTable();

  const userId = await requireActingUserId();
  const row = await queryOne<EmailSnoozeRow>(
    `INSERT INTO email_snoozes (
       user_id,
       thread_id,
       message_id,
       subject,
       snooze_until
     )
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, thread_id)
     DO UPDATE SET
       message_id = EXCLUDED.message_id,
       subject = EXCLUDED.subject,
       snooze_until = EXCLUDED.snooze_until,
       updated_at = NOW()
     RETURNING *`,
    [userId, input.threadId, input.messageId, input.subject, input.snoozeUntil]
  );

  if (!row) {
    throw new Error("Failed to snooze email thread.");
  }

  return toItem(row);
}

export async function removeEmailSnooze(threadId: string): Promise<void> {
  await ensureTable();
  const userId = await requireActingUserId();
  await query(
    `DELETE FROM email_snoozes
     WHERE user_id = $1
       AND thread_id = $2`,
    [userId, threadId]
  );
}
