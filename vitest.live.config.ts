import { readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Separate from vitest.config.ts on purpose: these hit a real model, cost
// tokens, and are not deterministic. `npm test` must never pick them up.
//
// They also hit the real DB (streamAssistantText reads model settings from it),
// so they need the same env as `next dev`. Next auto-loads .env.local; vitest
// does not — so load it here. Only keys NOT already exported are injected, so a
// real secret passed on the command line wins over a stub in the file:
//
//   MLX_API_KEY=sk-... npm run draft:check
//
// MLX_API_KEY is a Vercel "Sensitive" var; `vercel env pull` writes it to
// .env.local as a short stub, never the real value — the shell export above is
// how you supply the working key for a local run. (getSetting reads the DB
// `settings` row first and only falls back to MLX_API_KEY when that row is
// blank, so this env var matters only when the DB has no key configured.)
function loadDotEnvLocal(): Record<string, string> {
  const rootDir = fileURLToPath(new URL(".", import.meta.url));
  let text: string;
  try {
    text = readFileSync(path.join(rootDir, ".env.local"), "utf8");
  } catch {
    return {}; // no .env.local (CI, a fresh worktree) — nothing to inject
  }

  const env: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const separator = line.indexOf("=");
    if (separator === -1) continue;

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    // Exported env wins over the file, matching scripts/install-openclaw-local.mjs.
    if (process.env[key] === undefined) env[key] = value;
  }
  return env;
}

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.live.ts"],
    testTimeout: 180_000,
    env: loadDotEnvLocal(),
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
});
