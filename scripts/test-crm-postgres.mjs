// Disposable socket-only PostgreSQL cluster. Never reads a production DB URL.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Optional first argument: only suites whose file name contains it run.
const only = process.argv[2];
const wanted = (file) => !only || file.includes(only);
const skipped = { status: 0 };
const root = mkdtempSync(join(tmpdir(), "motion-crm-pg-"));
const data = join(root, "data");
const binary = (name) => process.env.CRM_TEST_PG_BIN ? join(process.env.CRM_TEST_PG_BIN, name) : name;
let started = false;
try {
  const shareArgs = process.env.CRM_TEST_PG_SHARE ? ["-L", process.env.CRM_TEST_PG_SHARE] : [];
  execFileSync(binary("initdb"), ["-D", data, "-U", "crm_test", "--auth=trust", "--no-locale", "--encoding=UTF8", ...shareArgs], { stdio: "pipe" });
  execFileSync(binary("pg_ctl"), ["-D", data, "-l", join(root, "postgres.log"), "-o", `-k ${root} -c listen_addresses='' -c max_connections=12`, "-w", "start"], { stdio: "pipe" });
  started = true;
  const run = (file, env) => wanted(file)
    ? spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", file, "--maxWorkers=1"], { stdio: "inherit", env: { ...process.env, ...env } })
    : skipped;
  const databaseUrl = `postgresql://crm_test@localhost/postgres?host=${encodeURIComponent(root)}`;
  const result = run("src/lib/crm/__tests__/store.postgres.test.ts", { DATABASE_URL: databaseUrl, CRM_TEST_DATABASE_URL: databaseUrl });
  // A database of its own, named after the suite; created only when the suite runs.
  const own = (file, name) => {
    if (!wanted(file)) return { url: "" };
    execFileSync(binary("createdb"), ["-h", root, "-U", "crm_test", name], { stdio: "pipe" });
    return { url: `postgresql://crm_test@localhost/${name}?host=${encodeURIComponent(root)}` };
  };
  // Every module's startup schema, CRM included, from an empty database of its own.
  const startupFile = "src/lib/__tests__/startup-schema.postgres.test.ts";
  const startupUrl = own(startupFile, "motion_startup").url;
  const startup = run(startupFile, { DATABASE_URL: startupUrl, STARTUP_SCHEMA_TEST_DATABASE_URL: startupUrl });
  // Ongoing-deal billing tables. This suite and the first both create public.users,
  // so it gets a database of its own.
  const billingFile = "src/lib/crm/__tests__/billing.postgres.test.ts";
  const billingUrl = own(billingFile, "motion_billing").url;
  const billing = run(billingFile, { DATABASE_URL: billingUrl, CRM_TEST_DATABASE_URL: billingUrl });
  // Project plans (tasks, phases, dependencies) from db/init.sql, in a database of their own.
  const projectsFile = "src/lib/__tests__/project-plan-data.postgres.test.ts";
  const projectsUrl = own(projectsFile, "motion_projects").url;
  const projects = run(projectsFile, { DATABASE_URL: projectsUrl, PROJECTS_TEST_DATABASE_URL: projectsUrl });
  // Introductions map: person links and the reader's queue.
  const linksFile = "src/lib/crm/__tests__/links.postgres.test.ts";
  const linksUrl = own(linksFile, "motion_links").url;
  const links = run(linksFile, { DATABASE_URL: linksUrl, CRM_TEST_DATABASE_URL: linksUrl });
  process.exitCode = [result, startup, billing, projects, links].map((r) => r.status ?? 1).find((status) => status !== 0) ?? 0;
} finally {
  if (started) execFileSync(binary("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { stdio: "pipe" });
  // Retain logs and the synthetic database for inspection; do not erase files.
  console.log(`Disposable CRM test database stopped; artifacts: ${root}`);
}
