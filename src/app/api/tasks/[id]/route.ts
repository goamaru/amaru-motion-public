import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, queryOne } from "@/lib/db";
import { decorateTaskPriority } from "@/lib/task-priority";
import type { Task, UpdateTaskInput } from "@/lib/types";
import {
  isValidDateInput,
  validateOrderedDates,
} from "@/lib/date-utils";

const VALID_TASK_STATUSES = new Set<Task["status"]>([
  "pending",
  "scheduled",
  "in_progress",
  "waiting",
  "done",
]);

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;
  const body: UpdateTaskInput = await req.json();

  const existing = await queryOne<
    Pick<Task, "id" | "parent_id" | "project_id" | "planned_start" | "planned_end">
  >(
    `SELECT id, parent_id, project_id, planned_start, planned_end
     FROM tasks
     WHERE id = $1`,
    [id]
  );
  if (!existing) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  if (body.deadline !== undefined && body.deadline !== null && !isValidDateInput(body.deadline)) {
    return NextResponse.json(
      { error: "Deadline must be a valid date" },
      { status: 400 }
    );
  }

  if (body.planned_start !== undefined && body.planned_start !== null && !isValidDateInput(body.planned_start)) {
    return NextResponse.json(
      { error: "Start date must be a valid date" },
      { status: 400 }
    );
  }

  if (body.planned_end !== undefined && body.planned_end !== null && !isValidDateInput(body.planned_end)) {
    return NextResponse.json(
      { error: "End date must be a valid date" },
      { status: 400 }
    );
  }

  const nextPlannedStart =
    body.planned_start === undefined ? existing.planned_start : body.planned_start;
  const nextPlannedEnd =
    body.planned_end === undefined ? existing.planned_end : body.planned_end;
  const plannedDateError = validateOrderedDates(
    nextPlannedStart,
    nextPlannedEnd,
    "End date must be after start date"
  );
  if (plannedDateError) {
    return NextResponse.json(
      { error: plannedDateError },
      { status: 400 }
    );
  }

  if (body.priority !== undefined) {
    if (!Number.isInteger(body.priority) || body.priority < 1 || body.priority > 4) {
      return NextResponse.json(
        { error: "Priority must be between 1 and 4" },
        { status: 400 }
      );
    }
  }

  if (body.status !== undefined && !VALID_TASK_STATUSES.has(body.status)) {
    return NextResponse.json(
      { error: "Status must be pending, scheduled, in_progress, waiting, or done" },
      { status: 400 }
    );
  }

  if (body.estimated_minutes !== undefined && body.estimated_minutes !== null) {
    if (
      !Number.isInteger(body.estimated_minutes) ||
      body.estimated_minutes <= 0
    ) {
      return NextResponse.json(
        { error: "Estimated minutes must be a positive integer" },
        { status: 400 }
      );
    }
  }

  if (body.sort_order !== undefined) {
    if (!Number.isInteger(body.sort_order)) {
      return NextResponse.json(
        { error: "Sort order must be an integer" },
        { status: 400 }
      );
    }
  }

  // Build dynamic SET clause from provided fields
  const setClauses: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  const allowedFields: (keyof UpdateTaskInput)[] = [
    "title",
    "description",
    "priority",
    "estimated_minutes",
    "deadline",
    "status",
    "project",
    "category",
    "parent_id",
    "sort_order",
    "project_id",
    "planned_start",
    "planned_end",
  ];

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      setClauses.push(`${field} = $${paramIndex}`);
      values.push(body[field]);
      paramIndex++;
    }
  }

  // Project consistency check
  if (body.parent_id !== undefined || body.project_id !== undefined) {
    const newParentId = body.parent_id ?? existing.parent_id;
    const newProjectId = body.project_id ?? existing.project_id;

    if (newParentId) {
      const parent = await queryOne<{ project_id: string | null }>(
        `SELECT project_id FROM tasks WHERE id = $1`,
        [newParentId]
      );
      if (!parent) {
        return NextResponse.json(
          { error: "Parent task not found" },
          { status: 404 }
        );
      }

      const parentProjectId = parent.project_id ?? null;
      const childProjectId = newProjectId ?? null;

      if (parentProjectId !== childProjectId) {
        return NextResponse.json(
          { error: "Child task's project_id must match parent's project_id" },
          { status: 400 }
        );
      }
    }
  }

  // If marking as done, set completed_at
  const newStatus: string | undefined = body.status;
  if (newStatus === "done") {
    setClauses.push(`completed_at = NOW()`);
  } else if (newStatus) {
    setClauses.push(`completed_at = NULL`);
  }

  if (setClauses.length === 0) {
    return NextResponse.json(
      { error: "No fields to update" },
      { status: 400 }
    );
  }

  values.push(id);
  const updated = await query<Task>(
    `UPDATE tasks SET ${setClauses.join(", ")} WHERE id = $${paramIndex} RETURNING *`,
    values
  );

  return NextResponse.json(decorateTaskPriority(updated[0]));
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;

  const existing = await queryOne<Task>(
    `SELECT id FROM tasks WHERE id = $1`,
    [id]
  );
  if (!existing) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  await query(`DELETE FROM tasks WHERE id = $1`, [id]);
  return NextResponse.json({ deleted: true });
}
