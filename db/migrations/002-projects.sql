-- db/migrations/002-projects.sql
-- Project Management — Pass 1

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT,
  deadline TIMESTAMPTZ NOT NULL,
  start_date TIMESTAMPTZ DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'archived')),
  CHECK (deadline > start_date),
  color TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS set_projects_updated_at ON projects;
CREATE TRIGGER set_projects_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Add project columns to tasks
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS planned_start TIMESTAMPTZ;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS planned_end TIMESTAMPTZ;

-- Validation: planned_end must be after planned_start (idempotent)
DO $$ BEGIN
  ALTER TABLE tasks ADD CONSTRAINT chk_planned_dates
    CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end > planned_start);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Indexes for project queries
CREATE INDEX IF NOT EXISTS idx_tasks_project_parent ON tasks (project_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project_sort ON tasks (project_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks (project_id, status);
