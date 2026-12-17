#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import pg from "pg";

const execFileAsync = promisify(execFile);
const { Client } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const envLocalPath = path.join(repoRoot, ".env.local");
const snippetPath = path.join(repoRoot, "openclaw", "generated", "motion.env.local.snippet");

const ENV_BLOCK_START = "# >>> OpenClaw sidecar >>>";
const ENV_BLOCK_END = "# <<< OpenClaw sidecar <<<";

function parseEnv(text) {
  const values = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) continue;

    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    values[key] = value;
  }

  return values;
}

function upsertBlock(existing, block) {
  const pattern = new RegExp(
    `${ENV_BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${ENV_BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`,
    "m"
  );

  if (pattern.test(existing)) {
    return existing.replace(pattern, block);
  }

  const trimmed = existing.trimEnd();
  return `${trimmed}${trimmed ? "\n\n" : ""}${block}`;
}

let envLocalText = "";
try {
  envLocalText = await readFile(envLocalPath, "utf8");
} catch (error) {
  if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
    throw error;
  }
}

const ownerId = (process.env.MOTION_AGENT_USER_ID ?? parseEnv(envLocalText).MOTION_AGENT_USER_ID ?? "")
  .trim().replace(/^["']|["']$/g, "").trim();
if (!ownerId) {
  throw new Error("Set MOTION_AGENT_USER_ID to the intended Motion users.id before installing. Keep it outside the managed OpenClaw block in .env.local.");
}

await execFileAsync(process.execPath, [path.join(repoRoot, "scripts", "generate-openclaw-sidecar-config.mjs")], {
  cwd: repoRoot,
});

const snippetText = await readFile(snippetPath, "utf8");
const snippetEnv = parseEnv(snippetText);

const envBlock = `${ENV_BLOCK_START}
${snippetText.trimEnd()}
${ENV_BLOCK_END}
`;

const updatedEnvLocal = upsertBlock(envLocalText, envBlock);
await writeFile(envLocalPath, updatedEnvLocal, "utf8");

const mergedEnv = {
  ...parseEnv(updatedEnvLocal),
  ...process.env,
};

const databaseUrl = mergedEnv.DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required in .env.local or the current environment");
}

const client = new Client({ connectionString: databaseUrl });
await client.connect();

try {
  await client.query(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      label TEXT,
      category TEXT DEFAULT 'general',
      is_secret BOOLEAN DEFAULT FALSE,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  const settingPairs = [
    ["assistant_backend", snippetEnv.ASSISTANT_BACKEND ?? "openclaw"],
    ["assistant_sidecar_url", snippetEnv.ASSISTANT_SIDECAR_URL ?? "http://127.0.0.1:18789"],
    ["assistant_sidecar_model", snippetEnv.ASSISTANT_SIDECAR_MODEL ?? "openclaw"],
    ["assistant_sidecar_api_key", snippetEnv.ASSISTANT_SIDECAR_API_KEY ?? ""],
    ["assistant_memory_enabled", snippetEnv.ASSISTANT_MEMORY_ENABLED ?? "true"],
    ["assistant_voice_control_enabled", snippetEnv.ASSISTANT_VOICE_CONTROL_ENABLED ?? "false"],
  ];

  for (const [key, value] of settingPairs) {
    await client.query(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, value]
    );
  }
} finally {
  await client.end();
}

process.stdout.write(
  [
    "OpenClaw local install assets refreshed.",
    `- Updated ${envLocalPath}`,
    "- Synced assistant settings in Postgres",
    "- Generated fresh sidecar tokens under openclaw/generated/",
  ].join("\n") + "\n"
);
