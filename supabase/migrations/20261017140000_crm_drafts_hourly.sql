-- Gmail drafts are read again at most hourly, not on every five-minute run:
-- when the last complete pass over them finished.
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS drafts_refreshed_at TIMESTAMPTZ;
