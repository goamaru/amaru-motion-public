import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { listEvents } from "./google-calendar";
import { formatLocalTime, getSchedulingTimeZone } from "./calendar-busy";
import { query } from "./db";
import { getEffectivePriority, sortTasksByUrgency } from "./task-priority";
import { PRIORITY_LABELS, type Task } from "./types";
import { formatDateLabel } from "./date-utils";
import { createTtlCache, getCachedValue } from "./runtime-cache";
import { zonedDay } from "./time-zones";
import { errorForLog } from "./log-error";

const SYSTEM_PROMPTS_TTL_MS = 10_000;
const LIVE_CONTEXT_TTL_MS = 15_000;

const systemPromptsCache = createTtlCache<string>();
const liveContextCache = createTtlCache<string>();

function formatTaskContextLine(
  task: Pick<Task, "title" | "priority" | "deadline" | "estimated_minutes" | "scheduled_start"> & {
    effective_priority?: number;
  }
): string {
  const priority = PRIORITY_LABELS[task.effective_priority ?? task.priority] ?? PRIORITY_LABELS[4];
  const deadline = task.deadline
    ? ` due ${formatDateLabel(task.deadline, {
        month: "short",
        day: "numeric",
      })}`
    : "";
  const estimate = task.estimated_minutes ? ` (${task.estimated_minutes}m)` : "";
  const scheduled = task.scheduled_start
    ? ` scheduled ${new Date(task.scheduled_start).toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/New_York",
      })}`
    : " unscheduled";

  return `[${priority}] ${task.title}${estimate} —${deadline}${scheduled}`;
}

function getOverdueDays(deadline: string, now: Date): number {
  const dueDate = new Date(deadline);
  const dueStart = new Date(
    dueDate.getFullYear(),
    dueDate.getMonth(),
    dueDate.getDate()
  ).getTime();
  const todayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();

  return Math.max(1, Math.floor((todayStart - dueStart) / (24 * 60 * 60 * 1000)));
}

export async function loadSystemPrompts(): Promise<string> {
  return getCachedValue(systemPromptsCache, SYSTEM_PROMPTS_TTL_MS, async () => {
    const promptsDir = join(process.cwd(), "prompts");

    try {
      const files = await readdir(promptsDir);
      const mdFiles = files.filter(
        (file) => file.endsWith(".md") && file.toLowerCase() !== "readme.md"
      );

      const contents = await Promise.all(
        mdFiles.map((file) => readFile(join(promptsDir, file), "utf-8"))
      );

      return contents.join("\n\n---\n\n");
    } catch {
      console.warn("[assistant] No prompts directory found, using fallback prompt");
      return "You are a helpful calendar and productivity assistant for Arturo.";
    }
  });
}

async function buildLiveContextFresh(): Promise<string> {
  const parts: string[] = [];
  const now = new Date();
  const timeZone = await getSchedulingTimeZone();

  parts.push(`Current time: ${now.toLocaleString("en-US", { timeZone })}`);

  try {
    // The user's today, not the server's UTC one.
    const today = zonedDay(now, timeZone);
    const events = await listEvents(today.start, today.end);

    if (events.length > 0) {
      parts.push("\n## Today's Calendar Events");
      for (const event of events) {
        if (event.status === "cancelled") continue;

        const start = event.start?.dateTime
          ? formatLocalTime(new Date(event.start.dateTime), timeZone)
          : "All day";
        const end = event.end?.dateTime
          ? formatLocalTime(new Date(event.end.dateTime), timeZone)
          : "";

        parts.push(
          `- ${start}${end ? ` – ${end}` : ""}: ${event.summary ?? "(No title)"}`
        );
      }
    } else {
      parts.push("\n## Today's Calendar\nNo events scheduled today.");
    }
  } catch (error) {
    console.warn("[assistant] Could not load calendar:", errorForLog(error));
    parts.push("\n## Today's Calendar\n(Could not load calendar events)");
  }

  try {
    const startOfDay = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate()
    );
    const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
    const tasks = await query<Task>(
      `SELECT title, priority, deadline, estimated_minutes, status, scheduled_start
       FROM tasks
       WHERE status IN ('pending', 'scheduled', 'in_progress')
         AND parent_id IS NULL
       ORDER BY priority ASC, scheduled_start ASC NULLS LAST, deadline ASC NULLS LAST
       LIMIT 40`
    );
    const prioritizedTasks = sortTasksByUrgency(
      tasks.map((task) => ({
        ...task,
        effective_priority: getEffectivePriority(task),
      }))
    );

    if (prioritizedTasks.length > 0) {
      const scheduledToday = prioritizedTasks
        .filter((task) => {
          if (!task.scheduled_start) return false;
          const scheduledAt = new Date(task.scheduled_start);
          return scheduledAt >= startOfDay && scheduledAt < endOfDay;
        })
        .sort(
          (a, b) =>
            new Date(a.scheduled_start ?? 0).getTime() -
            new Date(b.scheduled_start ?? 0).getTime()
        );

      const overdueOrMissed = prioritizedTasks.filter((task) => {
        const missedScheduled =
          Boolean(task.scheduled_start) &&
          new Date(task.scheduled_start!).getTime() < now.getTime();
        const overdueDeadline =
          Boolean(task.deadline) &&
          new Date(task.deadline!).getTime() < startOfDay.getTime();

        return missedScheduled || overdueDeadline;
      });

      const overdueKeys = new Set(
        overdueOrMissed.map((task) => `${task.title}:${task.deadline ?? ""}:${task.scheduled_start ?? ""}`)
      );
      const unscheduledPriority = prioritizedTasks.filter(
        (task) =>
          !task.scheduled_start &&
          (task.effective_priority ?? task.priority) <= 2 &&
          !overdueKeys.has(`${task.title}:${task.deadline ?? ""}:${task.scheduled_start ?? ""}`)
      );

      const priorityCounts = prioritizedTasks.reduce<Record<number, number>>((counts, task) => {
        const priority = task.effective_priority ?? task.priority;
        counts[priority] = (counts[priority] ?? 0) + 1;
        return counts;
      }, {});

      parts.push("\n## Task Backlog Snapshot");
      parts.push(`- Total active top-level tasks: ${prioritizedTasks.length}`);
      parts.push(`- Scheduled today: ${scheduledToday.length}`);
      parts.push(`- Overdue or missed commitments: ${overdueOrMissed.length}`);
      parts.push(`- Unscheduled urgent/high tasks: ${unscheduledPriority.length}`);

      if (scheduledToday.length > 0) {
        parts.push("\n### Scheduled Today");
        for (const task of scheduledToday.slice(0, 6)) {
          parts.push(`- ${formatTaskContextLine(task)}`);
        }
      }

      if (overdueOrMissed.length > 0) {
        parts.push("\n### Overdue or Missed");
        for (const task of overdueOrMissed.slice(0, 6)) {
          const overdueNote = task.deadline
            ? ` (${getOverdueDays(task.deadline, now)} day${getOverdueDays(task.deadline, now) === 1 ? "" : "s"} overdue)`
            : task.scheduled_start
              ? " (missed scheduled slot)"
              : "";
          parts.push(`- ${formatTaskContextLine(task)}${overdueNote}`);
        }
      }

      if (unscheduledPriority.length > 0) {
        parts.push("\n### Priority Backlog");
        for (const task of unscheduledPriority.slice(0, 6)) {
          parts.push(`- ${formatTaskContextLine(task)}`);
        }
      }

      parts.push("\n### Backlog Summary");
      for (const priority of [1, 2, 3, 4]) {
        const count = priorityCounts[priority] ?? 0;
        if (count === 0) continue;
        const label = PRIORITY_LABELS[priority] ?? PRIORITY_LABELS[4];
        parts.push(`- ${label}: ${count} top-level task${count === 1 ? "" : "s"}`);
      }
    } else {
      parts.push("\n## Task Backlog Snapshot\nNo active tasks.");
    }
  } catch (error) {
    console.warn("[assistant] Could not load tasks:", error);
    parts.push("\n## Task Backlog Snapshot\n(Could not load tasks)");
  }

  return parts.join("\n");
}

export async function buildLiveContext(): Promise<string> {
  return getCachedValue(liveContextCache, LIVE_CONTEXT_TTL_MS, buildLiveContextFresh);
}

function composeAssistantSystemPrompt(basePrompt: string, liveContext: string): string {
  return `${basePrompt}\n\n---\n\n# Live Context\n${liveContext}`;
}

export async function buildAssistantSystemPrompt(
  liveContext?: string
): Promise<string> {
  const [basePrompt, resolvedLiveContext] = await Promise.all([
    loadSystemPrompts(),
    liveContext ? Promise.resolve(liveContext) : buildLiveContext(),
  ]);

  return composeAssistantSystemPrompt(basePrompt, resolvedLiveContext);
}
