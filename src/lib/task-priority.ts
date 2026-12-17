import { dateInputTimestamp, daysFromToday } from "./date-utils";
import { PRIORITY_LABELS, type Task } from "./types";

type TaskPriority = 1 | 2 | 3 | 4;
const DAY_MS = 24 * 60 * 60 * 1000;

function isTaskPriority(value: unknown): value is TaskPriority {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

/**
 * Resolve the priority level and label a task should render in a pill.
 *
 * Reads `effective_priority` first: a Low task due today is escalated to Urgent
 * by decorateTaskPriority, and rendering the stored `priority` would label it
 * "Low" while the rest of the app sorts it as Urgent.
 *
 * Anything off the 1-4 scale degrades to Low instead of being rendered as-is,
 * because the `.cmd-pri` pill only defines p1-p4 — an unknown level paints an
 * untinted pill that reads as a broken UI rather than as unfamiliar data.
 */
export function getPriorityDisplay(task: {
  priority?: number | null;
  effective_priority?: number | null;
}): { level: TaskPriority; label: string } {
  const raw = task.effective_priority ?? task.priority;
  const level = isTaskPriority(raw) ? raw : 4;
  return { level, label: PRIORITY_LABELS[level] };
}

type TaskPriorityShape = Pick<Task, "priority"> & {
  deadline?: string | null;
  status?: Task["status"];
  sort_order?: number;
  created_at?: string;
  effective_priority?: TaskPriority;
};

export function getDeadlinePriority(deadline: string | null | undefined): TaskPriority | null {
  if (!deadline) return null;

  const daysRemaining = daysFromToday(deadline);
  if (daysRemaining <= 0) return 1;
  if (daysRemaining === 1) return 2;
  if (daysRemaining === 2) return 3;
  return 4;
}

export function getEffectivePriority(task: TaskPriorityShape): TaskPriority {
  if (task.status === "done") return task.priority;

  const deadlinePriority = getDeadlinePriority(task.deadline);
  if (deadlinePriority === null) return task.priority;
  return Math.min(task.priority, deadlinePriority) as TaskPriority;
}

export function isPriorityEscalated(task: TaskPriorityShape): boolean {
  return getEffectivePriority(task) < task.priority;
}

function getCreatedAtTimestamp(task: TaskPriorityShape): number | null {
  if (!task.created_at) return null;
  const timestamp = new Date(task.created_at).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
}

function getTaskAgePressure(task: TaskPriorityShape): number {
  const createdAt = getCreatedAtTimestamp(task);
  if (createdAt === null) return 0;

  const now = Date.now();
  const ageDays = Math.max((now - createdAt) / DAY_MS, 0);
  if (!task.deadline) return ageDays;

  const deadlineTs = dateInputTimestamp(task.deadline);
  const totalRunwayDays = Math.max((deadlineTs - createdAt) / DAY_MS, 1);
  return ageDays / totalRunwayDays;
}

export function compareTaskUrgency(left: TaskPriorityShape, right: TaskPriorityShape): number {
  // Waiting tasks sink below active tasks
  const leftWaiting = left.status === "waiting" ? 1 : 0;
  const rightWaiting = right.status === "waiting" ? 1 : 0;
  if (leftWaiting !== rightWaiting) return leftWaiting - rightWaiting;

  const priorityDiff =
    (left.effective_priority ?? getEffectivePriority(left)) -
    (right.effective_priority ?? getEffectivePriority(right));
  if (priorityDiff !== 0) return priorityDiff;

  if (left.deadline && right.deadline) {
    const deadlineDiff = dateInputTimestamp(left.deadline) - dateInputTimestamp(right.deadline);
    if (deadlineDiff !== 0) return deadlineDiff;
  } else if (left.deadline) {
    return -1;
  } else if (right.deadline) {
    return 1;
  }

  const pressureDiff = getTaskAgePressure(right) - getTaskAgePressure(left);
  if (Math.abs(pressureDiff) > 0.0001) return pressureDiff;

  const leftCreated = getCreatedAtTimestamp(left) ?? 0;
  const rightCreated = getCreatedAtTimestamp(right) ?? 0;
  if (leftCreated !== rightCreated) return leftCreated - rightCreated;

  return (left.sort_order ?? 0) - (right.sort_order ?? 0);
}

export function sortTasksByUrgency<T extends TaskPriorityShape>(tasks: T[]): T[] {
  return [...tasks].sort(compareTaskUrgency);
}

export function decorateTaskPriority(task: Task): Task {
  const effectivePriority = getEffectivePriority(task);
  const subtasks = task.subtasks ? sortTasksByUrgency(task.subtasks.map(decorateTaskPriority)) : task.subtasks;

  return {
    ...task,
    effective_priority: effectivePriority,
    priority_escalated: effectivePriority < task.priority,
    subtasks,
  };
}

export function decorateTasksForDisplay(tasks: Task[]): Task[] {
  return sortTasksByUrgency(tasks.map(decorateTaskPriority));
}

/**
 * The completed tasks a "show past tasks" affordance should list, most-recently
 * completed first. Ordering by completion time (not urgency) puts a just-
 * finished — or accidentally-checked — task at the top where it's found again.
 *
 * Falls back to updated_at because older done tasks can predate completed_at
 * tracking; without it they'd sort as epoch and bury a recent completion.
 */
export function getCompletedTasks<
  T extends { status?: string; completed_at?: string | null; updated_at?: string | null },
>(tasks: T[]): T[] {
  const completedAtKey = (task: T) => task.completed_at ?? task.updated_at ?? "";
  return tasks
    .filter((task) => task.status === "done")
    .sort((left, right) => completedAtKey(right).localeCompare(completedAtKey(left)));
}
