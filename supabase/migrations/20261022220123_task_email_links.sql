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
