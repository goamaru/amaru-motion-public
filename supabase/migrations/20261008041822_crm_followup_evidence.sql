-- NULL means the conversation has not been assessed for an outstanding request.
-- Existing rows remain uncertain until the sorter reads a fresh source snapshot.
ALTER TABLE crm_conversations ADD COLUMN IF NOT EXISTS followup_needed BOOLEAN;
