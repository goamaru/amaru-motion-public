-- Settings table: key-value store for API keys and integration config.
-- Values are stored as text. Sensitive values (API keys) are only accessible
-- via authenticated API routes on the local Tailscale network.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  label TEXT,
  category TEXT DEFAULT 'general',
  is_secret BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Seed with known setting keys (empty values — user fills in via UI)
INSERT INTO settings (key, value, label, category, is_secret) VALUES
  ('hubspot_access_token', '', 'Access Token', 'hubspot', TRUE),
  ('hubspot_portal_id', '', 'Portal ID', 'hubspot', FALSE),
  ('mlx_base_url', 'http://localhost:8080/v1', 'MLX API URL', 'ai', FALSE),
  ('mlx_model', 'mlx-community/Qwen2.5-7B-Instruct-4bit', 'MLX Model', 'ai', FALSE)
ON CONFLICT (key) DO NOTHING;
