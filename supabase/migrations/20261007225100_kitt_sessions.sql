-- Additive: retain prior history; assign it only when ownership is unambiguous.
CREATE TABLE IF NOT EXISTS kitt_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  title TEXT NOT NULL DEFAULT 'New session' CHECK (length(title) BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kitt_sessions_owner_recent ON kitt_sessions(user_id, updated_at DESC, id DESC);
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES kitt_sessions(id);
CREATE INDEX IF NOT EXISTS chat_messages_session_history ON chat_messages(session_id, created_at DESC, id DESC);
-- Unowned legacy rows are never guessed between multiple accounts.
DO $$
DECLARE owner_id UUID; legacy_id UUID;
BEGIN
  IF (SELECT count(*) FROM public.users) = 1 AND EXISTS (SELECT 1 FROM chat_messages WHERE session_id IS NULL) THEN
    SELECT id INTO owner_id FROM public.users;
    INSERT INTO kitt_sessions(user_id,title) VALUES(owner_id,'Earlier conversation') RETURNING id INTO legacy_id;
    UPDATE chat_messages SET session_id=legacy_id WHERE session_id IS NULL;
  END IF;
END $$;
ALTER TABLE kitt_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE kitt_sessions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON kitt_sessions FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON kitt_sessions FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON kitt_sessions FROM authenticated; END IF;
END $$;
