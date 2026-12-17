-- Assistant sidecar settings for OpenClaw/KITT integration.
-- These keys let Amaru Motion stay the system of record while delegating
-- optional agent orchestration to a local sidecar.

INSERT INTO settings (key, value, label, category, is_secret) VALUES
  ('assistant_backend', 'mlx', 'Assistant Backend', 'ai', FALSE),
  ('assistant_sidecar_url', '', 'OpenClaw Sidecar URL', 'ai', FALSE),
  ('assistant_sidecar_model', 'default', 'OpenClaw Model', 'ai', FALSE),
  ('assistant_sidecar_api_key', '', 'OpenClaw API Key', 'ai', TRUE),
  ('assistant_memory_enabled', 'true', 'Persist Conversation State', 'ai', FALSE),
  ('assistant_voice_control_enabled', 'true', 'Allow Sidecar Voice Control', 'ai', FALSE),
  ('kitt_voice_url', 'http://localhost:8400', 'KITT Voice Server URL', 'ai', FALSE)
ON CONFLICT (key) DO NOTHING;
