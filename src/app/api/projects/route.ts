import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-guard';
import { pool, query } from '@/lib/db';
import type { Project } from '@/lib/types';
import { withPlanStatus } from '@/lib/project-plan-data';
import {
  compareDateInputs,
  dateToInputValue,
  isValidDateInput,
} from '@/lib/date-utils';
import {
  DEFAULT_PROJECT_TEMPLATE_ID,
  isProjectTemplateId,
  seedProjectTemplate,
} from '@/lib/project-templates';

export async function GET(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { searchParams } = new URL(req.url);
  const statusFilter = searchParams.get('status') ?? 'active';

  let whereClause = `WHERE status != 'archived'`;
  if (statusFilter === 'archived') {
    whereClause = `WHERE status = 'archived'`;
  } else if (statusFilter === 'all') {
    whereClause = '';
  } else if (statusFilter !== 'active') {
    return NextResponse.json({ error: 'Invalid status filter' }, { status: 400 });
  }

  const projects = await query<Project>(
    `SELECT * FROM projects ${whereClause} ORDER BY deadline ASC`
  );

  return NextResponse.json(await withPlanStatus(projects));
}

export async function POST(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  const body = await req.json();

  if (!body.name?.trim()) {
    return NextResponse.json({ error: 'Name is required' }, { status: 400 });
  }
  if (!body.deadline) {
    return NextResponse.json({ error: 'Deadline is required' }, { status: 400 });
  }

  const startDate = body.start_date || dateToInputValue(new Date());

  if (!isValidDateInput(body.deadline)) {
    return NextResponse.json({ error: 'Deadline must be a valid date' }, { status: 400 });
  }
  if (!isValidDateInput(startDate)) {
    return NextResponse.json({ error: 'Start date must be a valid date' }, { status: 400 });
  }
  if (compareDateInputs(body.deadline, startDate) <= 0) {
    return NextResponse.json({ error: 'Deadline must be after start date' }, { status: 400 });
  }

  const templateId = isProjectTemplateId(body.template_id)
    ? body.template_id
    : DEFAULT_PROJECT_TEMPLATE_ID;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const projectResult = await client.query<Project>(
      `INSERT INTO projects (name, description, deadline, start_date, color, template_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        body.name.trim(),
        body.description?.trim() || null,
        body.deadline,
        startDate,
        body.color || null,
        templateId,
      ]
    );

    const project = projectResult.rows[0];

    await seedProjectTemplate(client, {
      projectId: project.id,
      templateId,
      startDate,
      deadline: body.deadline,
    });

    await client.query('COMMIT');
    return NextResponse.json(project, { status: 201 });
  } catch (error) {
    await client.query('ROLLBACK');
    const message =
      error instanceof Error ? error.message : 'Failed to create project';
    console.error('[projects] Create failed:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    client.release();
  }
}
