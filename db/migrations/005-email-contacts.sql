-- db/migrations/005-email-contacts.sql

CREATE TABLE IF NOT EXISTS email_contacts (
  email TEXT PRIMARY KEY,
  display_name TEXT,
  use_count INT NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_contacts_last_used
  ON email_contacts(last_used_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_email_contacts_use_count
  ON email_contacts(use_count DESC);
