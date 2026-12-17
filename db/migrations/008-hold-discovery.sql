-- Track the sent Gmail message that produced an automatically discovered hold.
-- The partial unique index makes repeated background scans idempotent while
-- preserving existing manually-created holds that have no message source.

ALTER TABLE holds
  ADD COLUMN IF NOT EXISTS source_message_id TEXT,
  ADD COLUMN IF NOT EXISTS source_thread_id TEXT,
  ADD COLUMN IF NOT EXISTS source_subject TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS holds_source_message_id_unique
  ON holds(source_message_id)
  WHERE source_message_id IS NOT NULL;
