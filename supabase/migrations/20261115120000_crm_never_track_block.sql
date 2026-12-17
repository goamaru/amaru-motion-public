-- When Spam on a Today card also blocked this address or domain (D36): from
-- that time on, Motion moves their new email to Gmail's Spam when it checks
-- mail. NULL means not blocked, which is every entry made before this, every
-- entry added in Settings, and Spam with its tick off. Added only when the
-- column is missing, so running this again changes nothing.
ALTER TABLE crm_never_track ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMPTZ;
