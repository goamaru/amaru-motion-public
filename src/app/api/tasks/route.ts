import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  getDatabaseErrorMessage,
  isDatabaseUnavailableError,
  query,
} from "@/lib/db";
import { decorateTaskPriority, decorateTasksForDisplay } from "@/lib/task-priority";
import type { Task, TaskDependency, CreateTaskInput } from "@/lib/types";
import {
  isValidDateInput,
  validateOrderedDates,
} from "@/lib/date-utils";

const TASK_SOURCES = new Set(["manual", "fireflies", "email"]);

export async function GET(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status");
    const parentId = searchParams.get("parent_id");
    const flat = searchParams.get("flat") === "true";
    const scope = searchParams.get("scope");

    // Reject conflicting params
    if (scope && (flat || parentId)) {
      return NextResponse.json(
        { error: "scope param cannot be combined with flat or parent_id" },
        { status: 400 }
      );
    }

    let sql = `SELECT * FROM tasks`;
    const conditions: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (status) {
      conditions.push(`status = $${paramIndex++}`);
      params.push(status);
    }

    if (parentId) {
      conditions.push(`parent_id = $${paramIndex++}`);
      params.push(parentId);
    } else if (!flat) {
      // By default, return only top-level tasks (subtasks are nested)
      conditions.push(`parent_id IS NULL`);
      if (scope === "standalone") {
        conditions.push(`project_id IS NULL`);
      }
    }

    if (conditions.length > 0) {
      sql += ` WHERE ` + conditions.join(` AND `);
    }

    sql += ` ORDER BY sort_order ASC, priority ASC, deadline ASC NULLS LAST, created_at DESC`;

    const tasks = await query<Task>(sql, params);

    // Nest subtasks under parents (unless flat mode)
    if (!flat && !parentId) {
      const taskIds = tasks.map((t) => t.id);
      if (taskIds.length > 0) {
        const subtasks = await query<Task>(
          `SELECT * FROM tasks
           WHERE parent_id = ANY($1)
           ORDER BY sort_order ASC, priority ASC, created_at ASC`,
          [taskIds]
        );

        const subtaskMap = new Map<string, Task[]>();
        for (const st of subtasks) {
          const list = subtaskMap.get(st.parent_id!) ?? [];
          list.push(st);
          subtaskMap.set(st.parent_id!, list);
        }

        for (const task of tasks) {
          task.subtasks = subtaskMap.get(task.id) ?? [];
        }

      }
    }

    // Every task returned can open the editor, including flat project tasks and
    // a parent's children. Keep its blockers present regardless of list shape.
    const taskIds = tasks.flatMap((task) => [task.id, ...(task.subtasks ?? []).map((subtask) => subtask.id)]);
    if (taskIds.length > 0) {
      const deps = await query<TaskDependency>(
        `SELECT td.*, t.title as depends_on_title, t.status as depends_on_status
           FROM task_dependencies td
           JOIN tasks t ON t.id = td.depends_on_id
           WHERE td.task_id = ANY($1)`,
        [taskIds]
      );

      const depMap = new Map<string, TaskDependency[]>();
      for (const d of deps) {
        const list = depMap.get(d.task_id) ?? [];
        list.push(d);
        depMap.set(d.task_id, list);
      }

      // Attach to tasks and their subtasks
      for (const task of tasks) {
        task.blocked_by = depMap.get(task.id) ?? [];
        if (task.subtasks) {
          for (const st of task.subtasks) {
            st.blocked_by = depMap.get(st.id) ?? [];
          }
        }
      }
    }

    return NextResponse.json(decorateTasksForDisplay(tasks));
  } catch (error) {
    console.error("[tasks] GET failed:", error);
    return NextResponse.json(
      { error: getDatabaseErrorMessage(error) },
      { status: isDatabaseUnavailableError(error) ? 503 : 500 }
    );
  }
}

export async function POST(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const body: CreateTaskInput = await req.json();

    if (!body.title?.trim()) {
      return NextResponse.json(
        { error: "Title is required" },
        { status: 400 }
      );
    }

    const priority = body.priority ?? 3;
    if (priority < 1 || priority > 4) {
      return NextResponse.json(
        { error: "Priority must be between 1 and 4" },
        { status: 400 }
      );
    }

    const source = body.source ?? "manual";
    if (!TASK_SOURCES.has(source)) {
      return NextResponse.json(
        { error: "Invalid task source" },
        { status: 400 }
      );
    }

    if (body.deadline && !isValidDateInput(body.deadline)) {
      return NextResponse.json(
        { error: "Deadline must be a valid date" },
        { status: 400 }
      );
    }

    if (body.planned_start && !isValidDateInput(body.planned_start)) {
      return NextResponse.json(
        { error: "Start date must be a valid date" },
        { status: 400 }
      );
    }

    if (body.planned_end && !isValidDateInput(body.planned_end)) {
      return NextResponse.json(
        { error: "End date must be a valid date" },
        { status: 400 }
      );
    }

    const plannedDateError = validateOrderedDates(
      body.planned_start,
      body.planned_end,
      "End date must be after start date"
    );
    if (plannedDateError) {
      return NextResponse.json(
        { error: plannedDateError },
        { status: 400 }
      );
    }

    // If parent_id is provided, verify it exists
    if (body.parent_id) {
      const parent = await query<Task>(
        `SELECT id, project_id FROM tasks WHERE id = $1`,
        [body.parent_id]
      );
      if (parent.length === 0) {
        return NextResponse.json(
          { error: "Parent task not found" },
          { status: 404 }
        );
      }

      // Project consistency: child's project_id must match parent's
      const parentProjectId = parent[0].project_id ?? null;
      const childProjectId = body.project_id ?? null;
      if (parentProjectId !== childProjectId) {
        return NextResponse.json(
          { error: "Child task's project_id must match parent's project_id" },
          { status: 400 }
        );
      }
    }

    const task = await query<Task>(
      `INSERT INTO tasks (title, description, priority, estimated_minutes, deadline, project, category, parent_id, project_id, planned_start, planned_end, sort_order, source, source_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        body.title.trim(),
        body.description?.trim() || null,
        priority,
        body.estimated_minutes || null,
        body.deadline || null,
        body.project?.trim() || null,
        body.category?.trim() || null,
        body.parent_id || null,
        body.project_id || null,
        body.planned_start || null,
        body.planned_end || null,
        body.sort_order ?? 0,
        source,
        body.source_ref?.trim() || null,
      ]
    );

    return NextResponse.json(decorateTaskPriority(task[0]), { status: 201 });
  } catch (error) {
    console.error("[tasks] POST failed:", error);
    return NextResponse.json(
      { error: getDatabaseErrorMessage(error) },
      { status: isDatabaseUnavailableError(error) ? 503 : 500 }
    );
  }
}
