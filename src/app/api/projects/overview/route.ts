import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-guard';
import { query } from '@/lib/db';
import { loadPlanClock, loadPlanPhases } from '@/lib/project-plan-data';
import type { ProjectsOverview } from '@/lib/project-plan';
import type { Project } from '@/lib/types';

/**
 * GET /api/projects/overview — every active project with its plan, for Home's
 * project previews and next project step. Home reads each one's status with the
 * same deriveProjectPlan() the project's own page uses, so the two always agree.
 * Not cached: a task finished in Projects shows on Home the next time it opens.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  const projects = await query<Project>(
    `SELECT * FROM projects WHERE status = 'active' ORDER BY deadline ASC`
  );
  const [plans, clock] = await Promise.all([
    loadPlanPhases(projects.map((project) => project.id), { notes: false }),
    loadPlanClock(),
  ]);

  return NextResponse.json({
    ...clock,
    projects: projects.map((project) => ({ project, phases: plans.get(project.id) ?? [] })),
  } satisfies ProjectsOverview);
}
