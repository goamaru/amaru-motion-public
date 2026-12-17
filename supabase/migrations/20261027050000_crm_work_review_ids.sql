-- Which "Who is…?" questions a parked email waits on, so answering one sends
-- only the email waiting on it back through sync, not every parked email.
ALTER TABLE crm_sync_work ADD COLUMN IF NOT EXISTS review_ids UUID[];
