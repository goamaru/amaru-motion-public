-- The mark a cold sales pitch gets: 'filtered' when the sorter flagged the
-- thread as one and it was kept out of the CRM, 'kept' when the user said to
-- keep it. NULL means no verdict. The word is never 'skipped', which the
-- sorter's own status uses. Added only when the column is missing, so running
-- this again changes nothing.
ALTER TABLE crm_conversations ADD COLUMN IF NOT EXISTS pitch TEXT CHECK (pitch IN ('filtered','kept'));
