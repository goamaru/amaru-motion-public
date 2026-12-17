import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, queryOne } from "@/lib/db";
import type { TaskDependency } from "@/lib/types";

/**
 * GET /api/tasks/[id]/dependencies
 * Returns what this task is blocked by and what it blocks.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;

  const blockedBy = await query<TaskDependency>(
    `SELECT td.*, t.title as depends_on_title, t.status as depends_on_status
     FROM task_dependencies td
     JOIN tasks t ON t.id = td.depends_on_id
     WHERE td.task_id = $1
     ORDER BY t.priority ASC`,
    [id]
  );

  const blocks = await query<TaskDependency>(
    `SELECT td.*, t.title as task_title
     FROM task_dependencies td
     JOIN tasks t ON t.id = td.task_id
     WHERE td.depends_on_id = $1
     ORDER BY t.priority ASC`,
    [id]
  );

  return NextResponse.json({ blocked_by: blockedBy, blocks });
}

/**
 * POST /api/tasks/[id]/dependencies
 * Add a dependency: this task (id) is blocked by depends_on_id.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;
  const body = await req.json();
  const dependsOnId: string | undefined = body.depends_on_id;

  if (!dependsOnId) {
    return NextResponse.json(
      { error: "depends_on_id is required" },
      { status: 400 }
    );
  }

  if (dependsOnId === id) {
    return NextResponse.json(
      { error: "A task cannot depend on itself" },
      { status: 400 }
    );
  }

  // Verify both tasks exist
  const task = await queryOne(`SELECT id FROM tasks WHERE id = $1`, [id]);
  const dep = await queryOne(`SELECT id FROM tasks WHERE id = $1`, [dependsOnId]);

  if (!task || !dep) {
    return NextResponse.json(
      { error: "Task not found" },
      { status: 404 }
    );
  }

  // Cannot depend on a main task (computed status)
  const depTask = await queryOne<{ project_id: string | null; parent_id: string | null }>(
    `SELECT project_id, parent_id FROM tasks WHERE id = $1`,
    [dependsOnId]
  );
  if (depTask && depTask.project_id && !depTask.parent_id) {
    return NextResponse.json(
      { error: "Cannot depend on a main task — main task status is computed from children" },
      { status: 400 }
    );
  }

  // Check for circular dependency (would dependsOnId already depend on id?)
  const circular = await queryOne(
    `WITH RECURSIVE dep_chain AS (
       SELECT depends_on_id FROM task_dependencies WHERE task_id = $1
       UNION ALL
       SELECT td.depends_on_id
       FROM task_dependencies td
       JOIN dep_chain dc ON td.task_id = dc.depends_on_id
     )
     SELECT 1 FROM dep_chain WHERE depends_on_id = $2 LIMIT 1`,
    [dependsOnId, id]
  );

  if (circular) {
    return NextResponse.json(
      { error: "This would create a circular dependency" },
      { status: 400 }
    );
  }

  try {
    const result = await query<TaskDependency>(
      `INSERT INTO task_dependencies (task_id, depends_on_id)
       VALUES ($1, $2)
       ON CONFLICT (task_id, depends_on_id) DO NOTHING
       RETURNING *`,
      [id, dependsOnId]
    );

    return NextResponse.json(result[0] ?? { exists: true }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to add dependency";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * DELETE /api/tasks/[id]/dependencies
 * Remove a dependency. Body: { depends_on_id: string }
 */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;
  const body = await req.json();
  const dependsOnId: string | undefined = body.depends_on_id;

  if (!dependsOnId) {
    return NextResponse.json(
      { error: "depends_on_id is required" },
      { status: 400 }
    );
  }

  await query(
    `DELETE FROM task_dependencies WHERE task_id = $1 AND depends_on_id = $2`,
    [id, dependsOnId]
  );

  return NextResponse.json({ deleted: true });
}
