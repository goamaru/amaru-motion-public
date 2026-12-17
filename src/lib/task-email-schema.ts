import { pool } from "./db";
import { schemaSetup } from "./schema-setup";

// Kept identical to the checked-in migration; parity is tested.
export const TASK_EMAIL_LINKS_SQL = `
CREATE TABLE IF NOT EXISTS task_email_links (
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  message_date TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  attachment_count INTEGER NOT NULL DEFAULT 0 CHECK (attachment_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, user_id, message_id)
);
CREATE INDEX IF NOT EXISTS task_email_links_user_task_recent
  ON task_email_links(user_id, task_id, created_at, message_id);
ALTER TABLE task_email_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_email_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON task_email_links FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON task_email_links FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON task_email_links FROM authenticated;
  END IF;
END $$;
`;

/** Auth.js is the account authority; only the server's scoped pg calls access
 * these rows. No Supabase browser policy or cross-account backfill is added. */
export const ensureTaskEmailLinks = schemaSetup(
  { relations: ["task_email_links", "task_email_links_user_task_recent"] },
  async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '10s'");
      await client.query("SET LOCAL statement_timeout = '30s'");
      await client.query("SELECT pg_advisory_xact_lock(176812, 7)");
      await client.query(TASK_EMAIL_LINKS_SQL);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },
);
