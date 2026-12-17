import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { runAsUser } from "@/lib/acting-user";
import { addTaskEmailLink, listTaskEmailLinks, removeTaskEmailLink } from "@/lib/task-email-links";
import { ensureTaskEmailLinks } from "@/lib/task-email-schema";
import { pool } from "@/lib/db";
import type { FullMessage } from "@/lib/google-gmail";

const OWNER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const TASK = "00000000-0000-4000-8000-000000000011";
const SECOND_TASK = "00000000-0000-4000-8000-000000000012";
const message = (id: string, subject = "Workshop invitation"): FullMessage => ({
  id, threadId: "thread-1", from: "Dana", to: "Me", subject, date: "2026-10-22",
  snippet: "Invitation preview", body: "Private body never stored", attachments: [], isRead: true,
});

// Only the dedicated disposable runner sets this. It never loads a project
// .env or accepts a connection to an existing/shared database.
describe.skipIf(!process.env.TASK_EMAIL_TEST_DATABASE_URL)("task email links against disposable Postgres", () => {
  let admin: Client;
  beforeAll(async () => {
    const target = new URL(process.env.TASK_EMAIL_TEST_DATABASE_URL!);
    if (process.env.DATABASE_URL !== target.toString() || target.username !== "task_email_test" || !target.searchParams.get("host")?.includes("motion-task-email-pg-")) {
      throw new Error("Refusing non-disposable task email database.");
    }
    admin = new Client({ connectionString: target.toString() });
    await admin.connect();
    await admin.query(`
      CREATE TABLE users(id UUID PRIMARY KEY);
      CREATE TABLE tasks(id UUID PRIMARY KEY, description TEXT, source TEXT, source_ref TEXT);
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    `);
    await ensureTaskEmailLinks();
    await admin.query("INSERT INTO users(id) VALUES($1),($2)", [OWNER, OTHER]);
  });
  beforeEach(async () => {
    await admin.query("TRUNCATE task_email_links, tasks CASCADE");
    await admin.query("INSERT INTO tasks(id,description,source,source_ref) VALUES($1,'Keep my working notes','email','original-message'),($2,'Second task','manual',NULL)", [TASK, SECOND_TASK]);
  });
  afterAll(async () => { await admin?.end(); await pool.end(); });

  it("keeps multiple emails, treats retries idempotently, and preserves task notes/source", async () => {
    await runAsUser(OWNER, async () => {
      const first = await addTaskEmailLink(TASK, message("original-message"));
      const duplicate = await addTaskEmailLink(TASK, message("original-message", "Attempted changed snapshot"));
      await addTaskEmailLink(TASK, message("follow-up"));
      expect(duplicate).toEqual(first);
      const links = await listTaskEmailLinks(TASK);
      expect(links).toHaveLength(2);
      expect(links[0].messageId).toBe("original-message");
      expect(links[1].messageId).toBe("follow-up");
    });
    expect((await admin.query("SELECT description,source,source_ref FROM tasks WHERE id=$1", [TASK])).rows[0]).toEqual({ description: "Keep my working notes", source: "email", source_ref: "original-message" });
    expect((await admin.query("SELECT column_name FROM information_schema.columns WHERE table_name='task_email_links' AND column_name IN ('body','html','description')")).rows).toHaveLength(0);
  });

  it("isolates accounts and tasks even when Gmail message IDs are identical", async () => {
    await runAsUser(OWNER, () => addTaskEmailLink(TASK, message("same-id", "Owner's private mail")));
    await runAsUser(OTHER, () => addTaskEmailLink(TASK, message("same-id", "Other person's private mail")));
    await runAsUser(OWNER, () => addTaskEmailLink(SECOND_TASK, message("same-id", "Different task")));
    expect(await runAsUser(OWNER, () => listTaskEmailLinks(TASK))).toMatchObject([{ subject: "Owner's private mail" }]);
    expect(await runAsUser(OTHER, () => listTaskEmailLinks(TASK))).toMatchObject([{ subject: "Other person's private mail" }]);
    await runAsUser(OWNER, () => removeTaskEmailLink(TASK, "same-id"));
    await runAsUser(OWNER, () => removeTaskEmailLink(TASK, "same-id")); // A repeated unlink is safe.
    expect(await runAsUser(OWNER, () => listTaskEmailLinks(TASK))).toEqual([]);
    expect(await runAsUser(OTHER, () => listTaskEmailLinks(TASK))).toHaveLength(1);
    expect(await runAsUser(OWNER, () => listTaskEmailLinks(SECOND_TASK))).toHaveLength(1);
  });

  it("keeps only one link under concurrent retries", async () => {
    const links = await runAsUser(OWNER, () => Promise.all(Array.from({ length: 5 }, () => addTaskEmailLink(TASK, message("same-id")))));
    expect(new Set(links.map(link => link.createdAt)).size).toBe(1);
    expect(await runAsUser(OWNER, () => listTaskEmailLinks(TASK))).toHaveLength(1);
  });

  it("cleans up links when the task is removed and rejects unknown tasks", async () => {
    await runAsUser(OWNER, () => addTaskEmailLink(TASK, message("m1")));
    await admin.query("DELETE FROM tasks WHERE id=$1", [TASK]);
    expect((await admin.query("SELECT * FROM task_email_links WHERE task_id=$1", [TASK])).rows).toEqual([]);
    await expect(runAsUser(OWNER, () => addTaskEmailLink(TASK, message("m2")))).rejects.toMatchObject({ code: "23503" });
  });

  it("enables RLS and denies public API roles, including preexisting default grants", async () => {
    expect((await admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='task_email_links'::regclass")).rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    expect((await admin.query("SELECT * FROM pg_policies WHERE tablename='task_email_links'")).rows).toEqual([]);
    for (const role of ["anon", "authenticated"]) {
      expect((await admin.query("SELECT has_table_privilege($1,'task_email_links','SELECT,INSERT,UPDATE,DELETE') AS allowed", [role])).rows[0].allowed).toBe(false);
    }
    await runAsUser(OWNER, () => addTaskEmailLink(TASK, message("private")));
    // A role with accidental table SELECT privileges still cannot see rows.
    await admin.query("CREATE ROLE task_email_reader NOLOGIN; GRANT SELECT ON task_email_links TO task_email_reader; SET ROLE task_email_reader");
    try { expect((await admin.query("SELECT * FROM task_email_links")).rows).toEqual([]); }
    finally { await admin.query("RESET ROLE"); }
  });
});
