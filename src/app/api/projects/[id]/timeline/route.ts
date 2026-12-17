import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-guard';
import { queryOne } from '@/lib/db';
import { loadPlanClock, loadPlanPhases } from '@/lib/project-plan-data';
import type { ProjectPlanResponse } from '@/lib/project-plan';

/**
 * GET /api/projects/[id]/timeline — the project's phases with their work, and
 * the day they are read on, for the timeline, the header and Focus.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;

  const project = await queryOne(`SELECT id FROM projects WHERE id = $1`, [id]);
  if (!project) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  const [plans, clock] = await Promise.all([loadPlanPhases([id]), loadPlanClock()]);
  return NextResponse.json({ ...clock, phases: plans.get(id) ?? [] } satisfies ProjectPlanResponse);
}
