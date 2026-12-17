// Disposable socket-only PostgreSQL cluster. Never reads a production DB URL.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "motion-kitt-pg-"));
const data = join(root, "data");
const binary = (name) => process.env.KITT_TEST_PG_BIN ? join(process.env.KITT_TEST_PG_BIN, name) : name;
let started = false;
try {
  const shareArgs = process.env.KITT_TEST_PG_SHARE ? ["-L", process.env.KITT_TEST_PG_SHARE] : [];
  execFileSync(binary("initdb"), ["-D", data, "-U", "crm_test", "--auth=trust", "--no-locale", "--encoding=UTF8", ...shareArgs], { stdio: "pipe" });
  execFileSync(binary("pg_ctl"), ["-D", data, "-l", join(root, "postgres.log"), "-o", `-k ${root} -c listen_addresses='' -c max_connections=12`, "-w", "start"], { stdio: "pipe" });
  started = true;
  const databaseUrl = `postgresql://crm_test@localhost/postgres?host=${encodeURIComponent(root)}`;
  const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "src/lib/__tests__/kitt-sessions.postgres.test.ts", "--maxWorkers=1"], {
    stdio: "inherit", env: { ...process.env, DATABASE_URL: databaseUrl, KITT_TEST_DATABASE_URL: databaseUrl },
  });
  process.exitCode = result.status ?? 1;
} finally {
  if (started) execFileSync(binary("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { stdio: "pipe" });
  // Retain logs and the synthetic database for inspection; do not erase files.
  console.log(`Disposable KITT test database stopped; artifacts: ${root}`);
}
