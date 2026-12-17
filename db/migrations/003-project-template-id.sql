-- db/migrations/003-project-template-id.sql
-- Add template_id column to projects table.
-- Existing projects default to 'blank' (no seeded structure).
-- Back-fill known conference projects by name match.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS template_id TEXT NOT NULL DEFAULT 'blank';

-- Back-fill existing Conference Launch project
UPDATE projects
  SET template_id = 'conference'
  WHERE name ILIKE '%conference%'
    AND template_id = 'blank';
