-- Background Calendar cleanup has no browser session. Record the account that
-- created each hold so cron can delete events from the correct calendar.
ALTER TABLE holds
  ADD COLUMN IF NOT EXISTS user_id TEXT;

-- This installation historically had one owner. Claim legacy rows only when
-- that remains unambiguous; never assign another person's calendar by guess.
UPDATE holds
SET user_id = (SELECT id::text FROM users LIMIT 1)
WHERE user_id IS NULL
  AND (SELECT COUNT(*) FROM users) = 1;

CREATE INDEX IF NOT EXISTS idx_holds_user_status
  ON holds(user_id, status, expires_at);
