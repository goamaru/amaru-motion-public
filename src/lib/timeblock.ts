import { listEvents, createEvent } from "@/lib/google-calendar";
import { query } from "@/lib/db";
import { getEffectivePriority, sortTasksByUrgency } from "@/lib/task-priority";
import { PRIORITY_LABELS } from "@/lib/types";
import type { Task } from "@/lib/types";

// ─── Types ──────────────────────────────────────────────────

interface TimeSlot {
  start: Date;
  end: Date;
  durationMinutes: number;
}

interface ScheduledTask {
  task: Task;
  start: Date;
  end: Date;
}

export interface TimeblockResult {
  scheduled: Array<{
    taskId: string;
    title: string;
    priority: number;
    start: string;
    end: string;
    durationMinutes: number;
  }>;
  unscheduled: Array<{
    taskId: string;
    title: string;
    priority: number;
    reason: string;
  }>;
  openSlots: Array<{
    start: string;
    end: string;
    durationMinutes: number;
  }>;
  committed: boolean;
  message: string;
}

// ─── Slot-finding algorithm ─────────────────────────────────

function findOpenSlots(
  events: Array<{ start: Date; end: Date }>,
  dayStart: Date,
  dayEnd: Date,
  bufferMinutes = 15
): TimeSlot[] {
  const workStart = new Date(dayStart);
  workStart.setHours(8, 0, 0, 0);
  const workEnd = new Date(dayStart);
  workEnd.setHours(18, 0, 0, 0);

  const sorted = [...events].sort(
    (a, b) => a.start.getTime() - b.start.getTime()
  );

  const slots: TimeSlot[] = [];
  let cursor = workStart;

  for (const event of sorted) {
    if (event.end <= workStart || event.start >= workEnd) continue;

    const eventStart = event.start < workStart ? workStart : event.start;
    const eventEnd = event.end > workEnd ? workEnd : event.end;

    const slotEnd = new Date(
      eventStart.getTime() - bufferMinutes * 60 * 1000
    );

    if (slotEnd > cursor) {
      const duration = (slotEnd.getTime() - cursor.getTime()) / (60 * 1000);
      if (duration >= 15) {
        slots.push({
          start: new Date(cursor),
          end: new Date(slotEnd),
          durationMinutes: Math.floor(duration),
        });
      }
    }

    cursor = new Date(eventEnd.getTime() + bufferMinutes * 60 * 1000);
  }

  if (cursor < workEnd) {
    const duration = (workEnd.getTime() - cursor.getTime()) / (60 * 1000);
    if (duration >= 15) {
      slots.push({
        start: new Date(cursor),
        end: new Date(workEnd),
        durationMinutes: Math.floor(duration),
      });
    }
  }

  return slots;
}

function assignTasksToSlots(
  tasks: Task[],
  slots: TimeSlot[]
): { scheduled: ScheduledTask[]; unscheduled: Task[] } {
  const scheduled: ScheduledTask[] = [];
  const unscheduled: Task[] = [];
  const availableSlots = slots.map((s) => ({ ...s }));

  for (const task of tasks) {
    const duration = task.estimated_minutes ?? 30;
    let placed = false;

    for (let i = 0; i < availableSlots.length; i++) {
      const slot = availableSlots[i];
      if (slot.durationMinutes >= duration) {
        const taskStart = new Date(slot.start);
        const taskEnd = new Date(
          taskStart.getTime() + duration * 60 * 1000
        );

        scheduled.push({ task, start: taskStart, end: taskEnd });

        slot.start = taskEnd;
        slot.durationMinutes -= duration;

        placed = true;
        break;
      }
    }

    if (!placed) {
      unscheduled.push(task);
    }
  }

  return { scheduled, unscheduled };
}

// ─── Main timeblock function ────────────────────────────────

export async function runTimeblock(options: {
  commit: boolean;
}): Promise<TimeblockResult> {
  const now = new Date();
  const startOfDay = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  );
  const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

  // Get today's calendar events
  const rawEvents = await listEvents(startOfDay, endOfDay);
  const calendarEvents = rawEvents
    .filter((e) => e.status !== "cancelled" && e.start?.dateTime)
    .map((e) => ({
      start: new Date(e.start!.dateTime!),
      end: new Date(e.end!.dateTime!),
      summary: e.summary ?? "",
    }));

  const futureEvents = calendarEvents.filter((e) => e.end > now);

  // Get unscheduled tasks
  const tasks = await query<Task>(
    `SELECT t.* FROM tasks t
     WHERE t.status IN ('pending', 'in_progress')
       AND (
         (t.project_id IS NULL AND t.parent_id IS NULL)
         OR (t.project_id IS NOT NULL AND t.parent_id IS NOT NULL)
       )
       AND (t.scheduled_start IS NULL OR t.scheduled_start < $1)
     ORDER BY t.sort_order ASC, t.priority ASC, t.deadline ASC NULLS LAST`,
    [startOfDay.toISOString()]
  );

  if (tasks.length === 0) {
    return {
      message: "No tasks to schedule",
      committed: false,
      scheduled: [],
      unscheduled: [],
      openSlots: [],
    };
  }

  // Check dependency blockers
  const taskIds = tasks.map((t) => t.id);
  const blockedRows = await query<{ task_id: string }>(
    `SELECT DISTINCT td.task_id
     FROM task_dependencies td
     JOIN tasks dep ON dep.id = td.depends_on_id
     WHERE td.task_id = ANY($1) AND dep.status != 'done'`,
    [taskIds]
  );
  const blockedSet = new Set(blockedRows.map((r) => r.task_id));

  const schedulable = sortTasksByUrgency(tasks.filter((t) => !blockedSet.has(t.id)));
  const blocked = sortTasksByUrgency(tasks.filter((t) => blockedSet.has(t.id)));

  // Find open slots and assign
  const slots = findOpenSlots(futureEvents, startOfDay, endOfDay);
  const { scheduled, unscheduled: noSlot } = assignTasksToSlots(
    schedulable,
    slots
  );

  const unscheduled = [
    ...blocked.map((t) => ({
      taskId: t.id,
      title: t.title,
      priority: getEffectivePriority(t),
      reason: "Blocked by dependency",
    })),
    ...noSlot.map((t) => ({
      taskId: t.id,
      title: t.title,
      priority: getEffectivePriority(t),
      reason: "No available slot",
    })),
  ];

  // Commit: create Google Calendar events + update DB
  if (options.commit && scheduled.length > 0) {
    for (const item of scheduled) {
        const calEvent = await createEvent({
          summary: `📋 ${item.task.title}`,
          description: `Amaru Motion task (${PRIORITY_LABELS[getEffectivePriority(item.task)]})`,
          start: { dateTime: item.start.toISOString() },
          end: { dateTime: item.end.toISOString() },
          colorId: "11",
      });

      await query(
        `UPDATE tasks
         SET status = 'scheduled',
             scheduled_start = $1,
             scheduled_end = $2,
             google_event_id = $3
         WHERE id = $4`,
        [
          item.start.toISOString(),
          item.end.toISOString(),
          calEvent.id,
          item.task.id,
        ]
      );
    }
  }

  return {
    message: options.commit
      ? `Scheduled ${scheduled.length} task(s) on Google Calendar`
      : `Found ${slots.length} open slot(s), can schedule ${scheduled.length} of ${tasks.length} task(s)`,
    committed: options.commit,
    scheduled: scheduled.map((s) => ({
      taskId: s.task.id,
      title: s.task.title,
      priority: getEffectivePriority(s.task),
      start: s.start.toISOString(),
      end: s.end.toISOString(),
      durationMinutes: s.task.estimated_minutes ?? 30,
    })),
    unscheduled,
    openSlots: slots.map((s) => ({
      start: s.start.toISOString(),
      end: s.end.toISOString(),
      durationMinutes: s.durationMinutes,
    })),
  };
}
