/**
 * Reads projects' plans for the API: every task and dependency of the projects
 * asked about in two queries, however many projects and phases there are, built
 * into phases by buildPlanPhases(). The timeline, the project and list routes and
 * Home's overview all read through here, so they all see the same plan.
 */
import { query } from "./db";
import { getSchedulingTimeZone } from "./calendar-busy";
import {
  buildPlanPhases,
  deriveProjectPlan,
  planClock,
  type PlanClock,
  type PlanDependencyRow,
  type PlanPhase,
  type PlanTaskRow,
} from "./project-plan";
import type { Project } from "./types";

/**
 * Each project's phases, keyed by project id; a project with no tasks has none.
 * `notes: false` leaves out each task's Notes & Drafts, which can run long and
 * which Home's previews never show.
 */
export async function loadPlanPhases(
  projectIds: string[],
  { notes = true }: { notes?: boolean } = {}
): Promise<Map<string, PlanPhase[]>> {
  if (projectIds.length === 0) return new Map();
  const [rows, dependencies] = await Promise.all([
    query<PlanTaskRow>(
      `SELECT id, project_id, parent_id, title, status, priority, deadline, planned_start, planned_end,
              estimated_minutes, ${notes ? "description" : "NULL::text AS description"}, source, source_ref, sort_order
       FROM tasks
       WHERE project_id = ANY($1::uuid[])`,
      [projectIds]
    ),
    // Either end may be in another project: what a task waits on, and what waits on it.
    query<PlanDependencyRow>(
      `SELECT td.task_id, t.title AS task_title, t.status AS task_status, td.depends_on_id,
              dep.title AS depends_on_title, dep.status AS depends_on_status
       FROM task_dependencies td
       JOIN tasks t ON t.id = td.task_id
       JOIN tasks dep ON dep.id = td.depends_on_id
       WHERE t.project_id = ANY($1::uuid[]) OR dep.project_id = ANY($1::uuid[])
       ORDER BY td.created_at ASC`,
      [projectIds]
    ),
  ]);
  return buildPlanPhases(rows, dependencies);
}

/** Today in the user's scheduling zone, which every screen's "due tomorrow" counts from. */
export async function loadPlanClock(now: Date = new Date()): Promise<PlanClock> {
  return planClock(now, await getSchedulingTimeZone());
}

/**
 * Puts each project's status and task counts on it, from its plan: the Projects
 * list, the Command rail and the project page read these fields.
 */
export async function withPlanStatus<T extends Project>(projects: T[]): Promise<T[]> {
  const [plans, clock] = await Promise.all([
    loadPlanPhases(projects.map((project) => project.id), { notes: false }),
    loadPlanClock(),
  ]);
  for (const project of projects) {
    const view = deriveProjectPlan(project, plans.get(project.id) ?? [], clock);
    project.health = view.health;
    project.done_tasks = view.done;
    project.total_tasks = view.total;
    project.plan_tone = view.tone;
    project.plan_label = view.label;
  }
  return projects;
}
