-- Amaru Motion — Database Schema
-- PostgreSQL 17

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- Tasks
-- ============================================================
-- ============================================================
-- Projects
-- ============================================================
CREATE TABLE projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT,
  deadline TIMESTAMPTZ NOT NULL,
  start_date TIMESTAMPTZ DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'archived')),
  CHECK (deadline > start_date),
  color TEXT,
  template_id TEXT NOT NULL DEFAULT 'blank',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  priority INT NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  estimated_minutes INT,
  deadline TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'scheduled', 'in_progress', 'waiting', 'done')),
  project TEXT,
  category TEXT,
  recurring_rule TEXT,
  source TEXT CHECK (source IS NULL OR source IN ('manual', 'fireflies', 'email')),
  source_ref TEXT,
  scheduled_start TIMESTAMPTZ,
  scheduled_end TIMESTAMPTZ,
  google_event_id TEXT,
  parent_id UUID REFERENCES tasks(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  planned_start TIMESTAMPTZ,
  planned_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_planned_dates CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end > planned_start)
);

CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_tasks_deadline ON tasks(deadline) WHERE deadline IS NOT NULL;
CREATE INDEX idx_tasks_priority ON tasks(priority, status);
CREATE INDEX idx_tasks_parent ON tasks(parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX idx_tasks_sort ON tasks(sort_order);
CREATE INDEX idx_tasks_project_parent ON tasks(project_id, parent_id);
CREATE INDEX idx_tasks_project_sort ON tasks(project_id, sort_order);
CREATE INDEX idx_tasks_project_status ON tasks(project_id, status);

-- ============================================================
-- Task Dependencies (DAG — "task B is blocked by task A")
-- ============================================================
CREATE TABLE task_dependencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(task_id, depends_on_id),
  CHECK(task_id != depends_on_id)
);

CREATE INDEX idx_taskdep_task ON task_dependencies(task_id);
CREATE INDEX idx_taskdep_depends ON task_dependencies(depends_on_id);

-- ============================================================
-- Calendar Holds
-- ============================================================
CREATE TABLE holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT,
  prospect_name TEXT NOT NULL,
  prospect_email TEXT,
  proposed_times JSONB NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'expired', 'declined')),
  confirmed_time TIMESTAMPTZ,
  google_event_ids TEXT[] NOT NULL DEFAULT '{}',
  outreach_channel TEXT CHECK (outreach_channel IS NULL OR outreach_channel IN ('email', 'linkedin')),
  message_draft TEXT,
  expires_at TIMESTAMPTZ,
  source_message_id TEXT,
  source_thread_id TEXT,
  source_subject TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_holds_status ON holds(status);
CREATE INDEX idx_holds_expires ON holds(expires_at) WHERE status = 'pending';
CREATE INDEX idx_holds_user_status ON holds(user_id, status, expires_at);
CREATE UNIQUE INDEX holds_source_message_id_unique
  ON holds(source_message_id)
  WHERE source_message_id IS NOT NULL;

-- ============================================================
-- Clients
-- ============================================================
CREATE TABLE clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  address TEXT,
  package TEXT,
  agreement_generated_at TIMESTAMPTZ,
  agreement_sent_at TIMESTAMPTZ,
  onboarding_email_sent_at TIMESTAMPTZ,
  invoice_link TEXT,
  scheduling_link TEXT,
  status TEXT NOT NULL DEFAULT 'prospect'
    CHECK (status IN ('prospect', 'onboarding', 'active', 'inactive')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE email_contacts (
  email TEXT PRIMARY KEY,
  display_name TEXT,
  use_count INT NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_email_contacts_last_used
  ON email_contacts(last_used_at DESC NULLS LAST);

CREATE INDEX idx_email_contacts_use_count
  ON email_contacts(use_count DESC);

-- ============================================================
-- Booking Links
-- ============================================================
CREATE TABLE booking_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  duration_minutes INT NOT NULL,
  description TEXT,
  intake_fields JSONB NOT NULL DEFAULT '[]',
  buffer_before_minutes INT NOT NULL DEFAULT 0,
  buffer_after_minutes INT NOT NULL DEFAULT 0,
  availability_hours JSONB NOT NULL DEFAULT '{}',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- Bookings
-- ============================================================
CREATE TABLE bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_link_id UUID NOT NULL REFERENCES booking_links(id) ON DELETE CASCADE,
  guest_name TEXT NOT NULL,
  guest_email TEXT NOT NULL,
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  google_event_id TEXT,
  intake_data JSONB,
  status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('confirmed', 'cancelled', 'rescheduled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_bookings_time ON bookings(start_time, end_time);
CREATE INDEX idx_bookings_link ON bookings(booking_link_id);

-- ============================================================
-- Meeting Notes (Fireflies integration)
-- ============================================================
CREATE TABLE meeting_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fireflies_id TEXT UNIQUE,
  title TEXT,
  date TIMESTAMPTZ,
  duration_minutes INT,
  transcript TEXT,
  summary TEXT,
  action_items JSONB NOT NULL DEFAULT '[]',
  google_event_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- Chat History
-- ============================================================
CREATE TABLE chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_chat_created ON chat_messages(created_at DESC);
CREATE UNIQUE INDEX idx_chat_turn_role
  ON chat_messages ((metadata->>'turn_id'), role)
  WHERE metadata->>'source' = 'chat'
    AND metadata->>'turn_id' IS NOT NULL;

-- ============================================================
-- Scheduled Email Outbox
-- ============================================================
CREATE TABLE email_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  to_address TEXT NOT NULL,
  cc TEXT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  html_body TEXT,
  thread_id TEXT,
  in_reply_to TEXT,
  references_header TEXT,
  mode TEXT NOT NULL DEFAULT 'new'
    CHECK (mode IN ('new', 'reply', 'reply-all', 'forward')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'sent', 'cancelled', 'failed')),
  send_at TIMESTAMPTZ NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  gmail_message_id TEXT,
  gmail_thread_id TEXT,
  sent_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_email_outbox_status_send_at ON email_outbox(status, send_at);
CREATE INDEX idx_email_outbox_created_at ON email_outbox(created_at DESC);

CREATE TABLE email_snoozes (
  thread_id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  snooze_until TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_email_snoozes_until ON email_snoozes(snooze_until);

-- ============================================================
-- NextAuth.js tables (for session management)
-- ============================================================
CREATE TABLE accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  type TEXT NOT NULL,
  provider TEXT NOT NULL,
  "providerAccountId" TEXT NOT NULL,
  refresh_token TEXT,
  access_token TEXT,
  expires_at BIGINT,
  token_type TEXT,
  scope TEXT,
  id_token TEXT,
  session_state TEXT,
  UNIQUE(provider, "providerAccountId")
);

CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "sessionToken" TEXT UNIQUE NOT NULL,
  "userId" UUID NOT NULL,
  expires TIMESTAMPTZ NOT NULL
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  email TEXT UNIQUE,
  "emailVerified" TIMESTAMPTZ,
  image TEXT
);

CREATE TABLE verification_tokens (
  identifier TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  expires TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (identifier, token)
);

-- Foreign keys for NextAuth
ALTER TABLE accounts ADD CONSTRAINT fk_accounts_user
  FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE sessions ADD CONSTRAINT fk_sessions_user
  FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE;

-- ============================================================
-- Updated-at trigger
-- ============================================================
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tasks_updated_at BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER holds_updated_at BEFORE UPDATE ON holds
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER clients_updated_at BEFORE UPDATE ON clients
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER projects_updated_at BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER email_snoozes_updated_at BEFORE UPDATE ON email_snoozes
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
