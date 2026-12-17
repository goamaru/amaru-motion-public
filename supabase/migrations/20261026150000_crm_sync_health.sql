-- What the last CRM sync run did, step by step (email, meetings, drafts,
-- sorting, summaries), so Today and Settings can say when sync isn't working.
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS last_run_report JSONB;
-- A Google sign-out no longer turns sync off: sync keeps trying, Today asks
-- for Google to be reconnected, and the next run after that works again.
-- Sync that a sign-out turned off before this comes back on.
UPDATE crm_settings s SET sync_enabled=true,updated_at=now() FROM crm_sync_state x WHERE x.user_id=s.user_id AND NOT s.sync_enabled AND s.test_drive_done_at IS NOT NULL AND x.last_error IN ('reconnect_google','401');
