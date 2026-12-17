import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-guard';
import { pool, query, queryOne } from '@/lib/db';
import type { Project } from '@/lib/types';
import { withPlanStatus } from '@/lib/project-plan-data';
import {
  compareDateInputs,
  isValidDateInput,
} from '@/lib/date-utils';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;

  const project = await queryOne<Project>(
    `SELECT * FROM projects WHERE id = $1`,
    [id]
  );

  if (!project) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  await withPlanStatus([project]);
  return NextResponse.json(project);
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;
  const body = await req.json();

  const existing = await queryOne<Pick<Project, 'id' | 'start_date' | 'deadline'>>(
    `SELECT id, start_date, deadline FROM projects WHERE id = $1`,
    [id]
  );
  if (!existing) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  if (body.start_date === null) {
    return NextResponse.json({ error: 'Start date is required' }, { status: 400 });
  }
  if (body.deadline === null) {
    return NextResponse.json({ error: 'Deadline is required' }, { status: 400 });
  }

  const nextStartDate = body.start_date ?? existing.start_date;
  const nextDeadline = body.deadline ?? existing.deadline;

  if (body.start_date !== undefined && body.start_date !== null && !isValidDateInput(body.start_date)) {
    return NextResponse.json({ error: 'Start date must be a valid date' }, { status: 400 });
  }
  if (body.deadline !== undefined && body.deadline !== null && !isValidDateInput(body.deadline)) {
    return NextResponse.json({ error: 'Deadline must be a valid date' }, { status: 400 });
  }
  if (compareDateInputs(nextDeadline, nextStartDate) <= 0) {
    return NextResponse.json({ error: 'Deadline must be after start date' }, { status: 400 });
  }
  if (
    body.status !== undefined &&
    !['active', 'completed', 'archived'].includes(body.status)
  ) {
    return NextResponse.json({ error: 'Invalid project status' }, { status: 400 });
  }

  const setClauses: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  const allowedFields = ['name', 'description', 'deadline', 'start_date', 'status', 'color'] as const;

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      setClauses.push(`${field} = $${paramIndex}`);
      values.push(body[field]);
      paramIndex++;
    }
  }

  if (setClauses.length === 0) {
    return NextResponse.json({ error: 'No fields to update' }, { status: 400 });
  }

  values.push(id);
  const updated = await query<Project>(
    `UPDATE projects SET ${setClauses.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
    values
  );

  // A new deadline or start can change the status, so it goes back with the edit.
  return NextResponse.json((await withPlanStatus(updated))[0]);
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;

  const existing = await queryOne<Project>(
    `SELECT id FROM projects WHERE id = $1`,
    [id]
  );

  if (!existing) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM tasks WHERE project_id = $1`, [id]);
    await client.query(`DELETE FROM projects WHERE id = $1`, [id]);
    await client.query('COMMIT');
    return NextResponse.json({ deleted: true });
  } catch (error) {
    await client.query('ROLLBACK');
    const message =
      error instanceof Error ? error.message : 'Failed to delete project';
    console.error('[projects] Delete failed:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    client.release();
  }
}
