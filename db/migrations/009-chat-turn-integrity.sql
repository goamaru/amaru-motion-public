-- Keep request retries from creating duplicate durable chat turns.
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_turn_role
  ON chat_messages ((metadata->>'turn_id'), role)
  WHERE metadata->>'source' = 'chat'
    AND metadata->>'turn_id' IS NOT NULL;
