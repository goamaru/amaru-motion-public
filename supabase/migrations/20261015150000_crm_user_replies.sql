-- A reply the user sent from Motion, or "I replied another way", confirms they
-- are waiting on an answer: reminders follow the nudge rhythm until the other
-- person writes back or the user closes the conversation.
ALTER TABLE crm_conversations ADD COLUMN IF NOT EXISTS reply_confirmed_at TIMESTAMPTZ;
-- "I replied another way" (a booking link, a new thread, a call) starts the
-- follow-up clock like a sent email, though no email records it.
ALTER TABLE crm_conversations ADD COLUMN IF NOT EXISTS replied_elsewhere_at TIMESTAMPTZ;
