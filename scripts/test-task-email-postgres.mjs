// Disposable socket-only PostgreSQL cluster; never reads a project DB URL.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "motion-task-email-pg-"));
const data = join(root, "data");
const binary = (name) => process.env.TASK_EMAIL_TEST_PG_BIN ? join(process.env.TASK_EMAIL_TEST_PG_BIN, name) : name;
let started = false;
try {
  execFileSync(binary("initdb"), ["-D", data, "-U", "task_email_test", "--auth=trust", "--no-locale", "--encoding=UTF8"], { stdio: "pipe" });
  execFileSync(binary("pg_ctl"), ["-D", data, "-l", join(root, "postgres.log"), "-o", `-k ${root} -c listen_addresses='' -c max_connections=8`, "-w", "start"], { stdio: "pipe" });
  started = true;
  const databaseUrl = `postgresql://task_email_test@localhost/postgres?host=${encodeURIComponent(root)}`;
  const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "src/lib/__tests__/task-email-links.postgres.test.ts", "--maxWorkers=1"], {
    stdio: "inherit", env: { ...process.env, DATABASE_URL: databaseUrl, TASK_EMAIL_TEST_DATABASE_URL: databaseUrl },
  });
  process.exitCode = result.status ?? 1;
} finally {
  if (started) execFileSync(binary("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { stdio: "pipe" });
  console.log(`Disposable task email database stopped; artifacts: ${root}`);
}
