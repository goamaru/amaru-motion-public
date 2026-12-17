import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Client } from "pg";

// Runs only via scripts/test-crm-postgres.mjs, in its own empty database of the
// disposable cluster. Never point it at a shared database.
describe.skipIf(!process.env.PROJECTS_TEST_DATABASE_URL)(
  "project plans against disposable Postgres",
  { timeout: 60_000 },
  () => {
    const client = new Client({ connectionString: process.env.PROJECTS_TEST_DATABASE_URL });
    const ids: Record<string, string> = {};

    async function insertTask(key: string, fields: Record<string, unknown>) {
      const columns = Object.keys(fields);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO tasks (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
        Object.values(fields)
      );
      ids[key] = rows[0].id;
    }

    beforeAll(async () => {
      await client.connect();
      await client.query(readFileSync(new URL("../../../db/init.sql", import.meta.url), "utf8"));

      const project = await client.query<{ id: string }>(
        `INSERT INTO projects (name, deadline, start_date) VALUES ('Marathon Breakfast', '2027-04-19', '2026-10-19') RETURNING id`
      );
      const other = await client.query<{ id: string }>(
        `INSERT INTO projects (name, deadline, start_date) VALUES ('Career workshop', '2026-11-20', '2026-10-26') RETURNING id`
      );
      ids.project = project.rows[0].id;
      ids.other = other.rows[0].id;

      await insertTask("planning", { title: "Planning", project_id: ids.project, sort_order: 1, planned_start: "2026-10-19", planned_end: "2027-04-19" });
      await insertTask("outreach", { title: "Outreach", project_id: ids.project, sort_order: 0, planned_start: "2026-10-19", planned_end: "2026-12-04" });
      await insertTask("guests", { title: "Build the guest list", project_id: ids.project, parent_id: ids.outreach, status: "done", sort_order: 0 });
      await insertTask("send", {
        title: "Send invitation draft",
        project_id: ids.project,
        parent_id: ids.outreach,
        sort_order: 1,
        deadline: "2026-10-23",
        estimated_minutes: 10,
        description: "Lena wants it before Friday.",
        source: "email",
        source_ref: "msg-123",
      });
      await insertTask("budget", { title: "Confirm the planning budget", project_id: ids.project, parent_id: ids.planning });
      await insertTask("agenda", { title: "Agenda", project_id: ids.other });
      await insertTask("review", { title: "Review the agenda", project_id: ids.other, parent_id: ids.agenda });

      // The budget waits on the invitation; the other project's review waits on it too.
      await client.query(`INSERT INTO task_dependencies (task_id, depends_on_id) VALUES ($1, $2), ($3, $2)`, [ids.budget, ids.send, ids.review]);
    });

    afterAll(async () => {
      await client.end();
    });

    // Each test ends its pool, so each gets its own instance of the db module.
    beforeEach(() => {
      vi.resetModules();
    });

    it("builds each project's phases in two queries' worth of rows", async () => {
      const { pool } = await import("@/lib/db");
      try {
        const { loadPlanPhases } = await import("@/lib/project-plan-data");
        const plans = await loadPlanPhases([ids.project, ids.other]);

        const phases = plans.get(ids.project)!;
        expect(phases.map((phase) => phase.title)).toEqual(["Outreach", "Planning"]);
        const [guests, send] = phases[0].subtasks;
        expect(guests.status).toBe("done");
        expect(send).toMatchObject({
          title: "Send invitation draft",
          estimated_minutes: 10,
          source: "email",
          source_ref: "msg-123",
          description: "Lena wants it before Friday.",
          unblocks: ["Confirm the planning budget", "Review the agenda"],
        });
        // Timestamps arrive from pg as Dates and leave as ISO text.
        expect(typeof send.deadline).toBe("string");
        expect(new Date(send.deadline!).getTime()).toBe(new Date("2026-10-23T00:00:00").getTime());
        expect(phases[1].subtasks[0].waiting_on).toEqual(["Send invitation draft"]);
        expect(plans.get(ids.other)![0].subtasks[0].waiting_on).toEqual(["Send invitation draft"]);

        const withoutNotes = await loadPlanPhases([ids.project], { notes: false });
        expect(withoutNotes.get(ids.project)![0].subtasks[1].description).toBeNull();
        expect(await loadPlanPhases([])).toEqual(new Map());
      } finally {
        await pool.end();
      }
    });

    it("stamps each project with the status and counts its plan gives", async () => {
      const { pool } = await import("@/lib/db");
      try {
        const { withPlanStatus } = await import("@/lib/project-plan-data");
        const { rows } = await client.query(`SELECT * FROM projects WHERE id = $1`, [ids.project]);
        const [project] = await withPlanStatus(rows);
        expect(project).toMatchObject({ done_tasks: 1, total_tasks: 3 });
        expect(["on_track", "at_risk", "behind"]).toContain(project.health);
        expect(project.plan_tone).toBeTruthy();
      } finally {
        await pool.end();
      }
    });

    it("finds a finished dependency no longer blocking, and a finished dependent no longer waiting", async () => {
      await client.query(`UPDATE tasks SET status = 'done' WHERE id = $1`, [ids.review]);
      const { pool } = await import("@/lib/db");
      try {
        const { loadPlanPhases } = await import("@/lib/project-plan-data");
        const before = await loadPlanPhases([ids.project]);
        expect(before.get(ids.project)![0].subtasks[1].unblocks).toEqual(["Confirm the planning budget"]);

        await client.query(`UPDATE tasks SET status = 'done' WHERE id = $1`, [ids.send]);
        const plans = await loadPlanPhases([ids.project]);
        expect(plans.get(ids.project)![1].subtasks[0].waiting_on).toEqual([]);
      } finally {
        await pool.end();
      }
    });
  }
);
