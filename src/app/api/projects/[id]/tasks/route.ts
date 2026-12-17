import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-guard';
import { query, queryOne } from '@/lib/db';
import { decorateTasksForDisplay } from '@/lib/task-priority';
import type { Task, TaskDependency } from '@/lib/types';

function attachDependencies(task: Task, depMap: Map<string, TaskDependency[]>) {
  task.blocked_by = depMap.get(task.id) ?? [];
  task.subtasks = (task.subtasks ?? []).map((subtask) =>
    attachDependencies(subtask, depMap)
  );
  return task;
}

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

  // Get main tasks (parent_id IS NULL within project)
  const mainTasks = await query<Task>(
    `SELECT * FROM tasks
     WHERE project_id = $1 AND parent_id IS NULL
     ORDER BY sort_order ASC, priority ASC, created_at ASC`,
    [id]
  );

  // Get all sub-items
  const mainTaskIds = mainTasks.map(t => t.id);
  if (mainTaskIds.length > 0) {
    const subItems = await query<Task>(
      `SELECT * FROM tasks
       WHERE project_id = $1 AND parent_id IS NOT NULL
       ORDER BY sort_order ASC, priority ASC, created_at ASC`,
      [id]
    );

    const subMap = new Map<string, Task[]>();
    for (const sub of subItems) {
      const list = subMap.get(sub.parent_id!) ?? [];
      list.push(sub);
      subMap.set(sub.parent_id!, list);
    }

    // Load dependencies for all tasks
    const allIds = [...mainTaskIds, ...subItems.map(s => s.id)];
    const deps = await query<TaskDependency>(
      `SELECT td.*, t.title as depends_on_title, t.status as depends_on_status
       FROM task_dependencies td
       JOIN tasks t ON t.id = td.depends_on_id
       WHERE td.task_id = ANY($1)`,
      [allIds]
    );

    const depMap = new Map<string, TaskDependency[]>();
    for (const d of deps) {
      const list = depMap.get(d.task_id) ?? [];
      list.push(d);
      depMap.set(d.task_id, list);
    }

    for (const main of mainTasks) {
      const buildNestedTasks = (parentId: string): Task[] =>
        (subMap.get(parentId) ?? []).map((subtask) => ({
          ...subtask,
          subtasks: buildNestedTasks(subtask.id),
        }));

      main.subtasks = buildNestedTasks(main.id);
      attachDependencies(main, depMap);
    }
  }

  return NextResponse.json(decorateTasksForDisplay(mainTasks));
}
