import { query, queryOne } from "./db";
import { DEFAULT_DEEPINFRA_VOICE_MODEL } from "./deepinfra-voice";
import { schemaSetup } from "./schema-setup";
import { DEFAULT_TIME_ZONE } from "./time-zones";

/* ─── Auto-migrate ───────────────────────────────────── */

let seeded: Promise<void> | undefined;
const DEFAULT_MLX_MODEL = "mlx-community/Qwen2.5-7B-Instruct-4bit";
const DEFAULT_ASSISTANT_VOICE_CONTROL = "true";

const ensureSettingsTable = schemaSetup({ relations: ["settings"] }, async () => {
  await query(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      label TEXT,
      category TEXT DEFAULT 'general',
      is_secret BOOLEAN DEFAULT FALSE,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
});

// Reads that start together on a cold instance share one seed; a seed that
// fails is tried again by the next read.
function ensureTable(): Promise<void> {
  return (seeded ??= seedSettings().catch((error) => {
    seeded = undefined;
    throw error;
  }));
}

async function seedSettings(): Promise<void> {
  await ensureSettingsTable();

  // Seed known keys if empty. Unlike the table, this runs on every cold start,
  // so a key added here still reaches an existing database.
  await query(`
    INSERT INTO settings (key, value, label, category, is_secret) VALUES
      ('email_from_name', 'Arturo Natella', 'From Name', 'email', FALSE),
      ('hubspot_access_token', '', 'Access Token', 'hubspot', TRUE),
      ('hubspot_portal_id', '', 'Portal ID', 'hubspot', FALSE),
      ('fireflies_api_key', '', 'API Key', 'fireflies', TRUE),
      ('default_booking_link', '', 'Default Booking Link', 'booking', FALSE),
      ('meeting_type_profiles', '', 'Meeting Types', 'booking', FALSE),
      ('scheduling_time_zone', '${DEFAULT_TIME_ZONE}', 'Scheduling Time Zone (IANA, e.g. America/New_York)', 'booking', FALSE),
      ('zoom_account_id', '', 'Account ID', 'zoom', FALSE),
      ('zoom_client_id', '', 'Client ID', 'zoom', FALSE),
      ('zoom_client_secret', '', 'Client Secret', 'zoom', TRUE),
      ('google_places_api_key', '', 'Places API Key', 'google_maps', TRUE),
      ('mlx_base_url', 'http://localhost:8080/v1', 'MLX API URL', 'ai', FALSE),
      ('mlx_model', '${DEFAULT_MLX_MODEL}', 'MLX Model', 'ai', FALSE),
      ('mlx_api_key', '', 'MLX / Hosted Provider API Key (blank = local, no auth)', 'ai', TRUE),
      ('assistant_backend', 'openai', 'Assistant Backend (openai | mlx | claude | openclaw | vertex)', 'ai', FALSE),
      ('openai_api_key', '', 'OpenAI API Key', 'openai', TRUE),
      ('openai_model', 'gpt-6-luna', 'OpenAI Model', 'openai', FALSE),
      ('openai_reasoning_effort', 'low', 'Reasoning Effort (none | low)', 'openai', FALSE),
      ('assistant_sidecar_url', '', 'OpenClaw Sidecar URL', 'ai', FALSE),
      ('assistant_sidecar_model', 'openclaw', 'OpenClaw Request Model', 'ai', FALSE),
      ('assistant_sidecar_api_key', '', 'OpenClaw API Key', 'ai', TRUE),
      ('assistant_memory_enabled', 'true', 'Persist Conversation State', 'ai', FALSE),
      ('assistant_voice_control_enabled', '${DEFAULT_ASSISTANT_VOICE_CONTROL}', 'Allow Sidecar Voice Control', 'ai', FALSE),
      ('kitt_voice_url', 'http://localhost:8400', 'KITT Voice Server URL (local F5-TTS fallback)', 'ai', FALSE),
      ('cartesia_api_key', '', 'Cartesia API Key (set with voice ID to use hosted TTS)', 'ai', TRUE),
      ('cartesia_voice_id', '', 'Cartesia Voice ID (cloned KITT voice)', 'ai', FALSE),
      ('cartesia_model', 'sonic-3', 'Cartesia Model', 'ai', FALSE),
      ('deepinfra_api_key', '', 'DeepInfra API Key (set with voice ID; takes over from Cartesia)', 'ai', TRUE),
      ('deepinfra_voice_id', '', 'DeepInfra Voice ID (KITT''s voice, made from the reference clip)', 'ai', FALSE),
      ('deepinfra_voice_model', '${DEFAULT_DEEPINFRA_VOICE_MODEL}', 'DeepInfra Voice Model', 'ai', FALSE),
      ('claude_code_oauth_token', '', 'Claude Code OAuth Token (run: claude setup-token)', 'ai', TRUE),
      ('claude_model', '', 'Claude Model (blank = default)', 'ai', FALSE),
      ('claude_bin_path', '', 'Claude CLI Path (blank = claude)', 'ai', FALSE),
      ('mcp_bridge_secret', '', 'MCP Bridge Secret (auto-generated)', 'ai', TRUE),
      ('draft_voice_examples', '', 'Voice Examples (2-5 of your best sent emails, separated by ---)', 'email', FALSE),
      ('about_you_text', '', 'About you (facts AI drafts may use)', 'email', FALSE),
      ('about_you_links', '[]', 'Links you share (JSON)', 'email', FALSE),
      ('draft_writer_enabled', 'false', 'New AI writer for replies (true | false)', 'email', FALSE),
      ('draft_writer_effort', 'low', 'AI writer thinking (low | medium)', 'email', FALSE),
      ('vertex_project_id', '', 'GCP Project ID', 'vertex', FALSE),
      ('vertex_region', 'us-central1', 'Vertex Region', 'vertex', FALSE),
      ('vertex_model', 'google/gemma-4-26b-a4b-it-maas', 'Vertex Model', 'vertex', FALSE),
      ('wave_access_token', '', 'Wave Full Access Token', 'wave', TRUE),
      ('wave_business_id', '', 'Wave business ID (blank = your only business)', 'wave', FALSE)
    ON CONFLICT (key) DO NOTHING
  `);

  // Fix old labels and flags, which only this code writes. Never touch `value`
  // here: it holds the user's choice, and this runs on every cold start.
  await query(`UPDATE settings
    SET label = 'Assistant Backend (openai | mlx | claude | openclaw | vertex)'
    WHERE key = 'assistant_backend'
      AND label IN ('Assistant Backend (mlx | claude | openclaw)',
                    'Assistant Backend (mlx | claude | openclaw | vertex)')`);
  await query(`UPDATE settings SET is_secret = TRUE, category = 'openai', label = 'OpenAI API Key'
    WHERE key = 'openai_api_key' AND (is_secret IS NOT TRUE OR category <> 'openai')`);
  // A key saved before its row was seeded is a plain row, and GET /api/settings would send it whole.
  await query(`UPDATE settings SET is_secret = TRUE, category = 'wave', label = 'Wave Full Access Token'
    WHERE key = 'wave_access_token' AND (is_secret IS NOT TRUE OR category <> 'wave')`);
  await query(`UPDATE settings SET is_secret = TRUE, category = 'ai',
      label = 'DeepInfra API Key (set with voice ID; takes over from Cartesia)'
    WHERE key = 'deepinfra_api_key' AND (is_secret IS NOT TRUE OR category <> 'ai')`);
}

/* ─── CRUD ───────────────────────────────────────────── */

export interface Setting {
  key: string;
  value: string;
  label: string | null;
  category: string;
  is_secret: boolean;
  updated_at: string;
}

/**
 * Get a single setting value. Falls back to env var, then defaultValue.
 */
export async function getSetting(
  key: string,
  defaultValue = ""
): Promise<string> {
  await ensureTable();
  const row = await queryOne<{ value: string }>(
    `SELECT value FROM settings WHERE key = $1`,
    [key]
  );

  const dbValue = row?.value ?? "";
  if (dbValue) return dbValue;

  // Fall back to env var (key uppercased with dots replaced by underscores)
  const envKey = key.toUpperCase().replace(/\./g, "_");
  return process.env[envKey] ?? defaultValue;
}

/**
 * Set a setting value.
 */
export async function setSetting(key: string, value: string): Promise<void> {
  await ensureTable();
  await query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [key, value]
  );
}

/**
 * Get all settings, grouped by category.
 * Secret values are masked unless raw=true.
 */
export async function getAllSettings(
  raw = false
): Promise<Record<string, Setting[]>> {
  await ensureTable();
  const rows = await query<Setting>(
    `SELECT key, value, label, category, is_secret, updated_at
     FROM settings
     ORDER BY category, key`
  );

  const grouped: Record<string, Setting[]> = {};

  for (const row of rows) {
    const category = row.category || "general";
    if (!grouped[category]) grouped[category] = [];

    grouped[category].push({
      ...row,
      value: row.is_secret && !raw && row.value
        ? `${"•".repeat(Math.min(row.value.length, 20))}${row.value.slice(-4)}`
        : row.value,
    });
  }

  return grouped;
}

/**
 * Batch update multiple settings.
 */
export async function updateSettings(
  updates: Array<{ key: string; value: string }>
): Promise<void> {
  await ensureTable();
  for (const { key, value } of updates) {
    await setSetting(key, value);
  }
}
