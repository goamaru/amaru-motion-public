// SQL mirrors supabase/migrations/20261007225100_kitt_sessions.sql (parity tested).
import { pool } from "./db";
export const KITT_SESSION_SQL = "-- Additive: retain prior history; assign it only when ownership is unambiguous.\nCREATE TABLE IF NOT EXISTS kitt_sessions (\n  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),\n  user_id UUID NOT NULL REFERENCES public.users(id),\n  title TEXT NOT NULL DEFAULT 'New session' CHECK (length(title) BETWEEN 1 AND 100),\n  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),\n  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()\n);\nCREATE INDEX IF NOT EXISTS kitt_sessions_owner_recent ON kitt_sessions(user_id, updated_at DESC, id DESC);\nALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES kitt_sessions(id);\nCREATE INDEX IF NOT EXISTS chat_messages_session_history ON chat_messages(session_id, created_at DESC, id DESC);\n-- Unowned legacy rows are never guessed between multiple accounts.\nDO $$\nDECLARE owner_id UUID; legacy_id UUID;\nBEGIN\n  IF (SELECT count(*) FROM public.users) = 1 AND EXISTS (SELECT 1 FROM chat_messages WHERE session_id IS NULL) THEN\n    SELECT id INTO owner_id FROM public.users;\n    INSERT INTO kitt_sessions(user_id,title) VALUES(owner_id,'Earlier conversation') RETURNING id INTO legacy_id;\n    UPDATE chat_messages SET session_id=legacy_id WHERE session_id IS NULL;\n  END IF;\nEND $$;\nALTER TABLE kitt_sessions ENABLE ROW LEVEL SECURITY;\nALTER TABLE kitt_sessions FORCE ROW LEVEL SECURITY;\nREVOKE ALL ON kitt_sessions FROM PUBLIC;\nDO $$ BEGIN\n  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON kitt_sessions FROM anon; END IF;\n  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON kitt_sessions FROM authenticated; END IF;\nEND $$;\n";
let migration: Promise<void> | undefined;
export function ensureKittSessions(): Promise<void> {
  return migration ??= migrate().catch(error => { migration = undefined; throw error; });
}
async function migrate() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '30s'");
    await client.query("SELECT pg_advisory_xact_lock(176812, 2)");
    // Avoid DDL and legacy reassignment on every serverless cold start.
    const existing = await client.query("SELECT to_regclass('public.kitt_sessions') AS table_name");
    if (!existing.rows[0]?.table_name) await client.query(KITT_SESSION_SQL);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
