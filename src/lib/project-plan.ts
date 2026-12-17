/**
 * A project's plan as every screen reads it: its phases (the main tasks drawn as
 * timeline bars) with their work, and one status for each phase and for the
 * project. The timeline's pills, the project header and runway, the Projects
 * list and Home's previews all come from deriveProjectPlan(), so they can't
 * disagree. Pure: the API routes run it on the server, the screens in the browser.
 *
 * Status comes only from the work: an open task overdue or due within a day, a
 * phase or the project running past its date, and the pace rules computeHealth()
 * always applied. Being the current phase makes a pill green, never yellow. Opening
 * a phase, asking KITT, a focus timer or an AI draft feed nothing in here, so a
 * warning clears only when the work behind it is done.
 */
import type { PlanTone, Project, Task } from "./types";
import { deadlineKey } from "./home/attention";

export type { PlanTone };

/* ─── The plan's shape ───────────────────────────────── */

export interface PlanTask {
  id: string;
  title: string;
  status: Task["status"];
  priority: number;
  deadline: string | null;
  planned_start: string | null;
  planned_end: string | null;
  estimated_minutes: number | null;
  /** The task's own "Notes & Drafts". Null where the caller left them out. */
  description: string | null;
  source: Task["source"];
  /** For an email task, the Gmail message it was made from. */
  source_ref: string | null;
  sort_order: number;
  /** Unfinished tasks this one waits on, by title. */
  waiting_on: string[];
  /** Tasks that wait on this one, by title. */
  unblocks: string[];
  subtasks: PlanTask[];
}

/** A phase is a main task: one bar on the timeline, its work nested under it. */
export type PlanPhase = PlanTask;

/** One row of `tasks`, as the plan loader selects it. pg hands timestamps over as Dates. */
export interface PlanTaskRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  title: string;
  status: Task["status"];
  priority: number;
  deadline: string | Date | null;
  planned_start: string | Date | null;
  planned_end: string | Date | null;
  estimated_minutes: number | null;
  description: string | null;
  source: Task["source"];
  source_ref: string | null;
  sort_order: number;
}

/** One row of `task_dependencies`: `task_id` waits on `depends_on_id`. */
export interface PlanDependencyRow {
  task_id: string;
  task_title: string;
  task_status: string;
  depends_on_id: string;
  depends_on_title: string;
  depends_on_status: string;
}

/** The day the plan is read on, in the user's scheduling zone. */
export interface PlanClock {
  /** "YYYY-MM-DD". */
  todayKey: string;
  timeZone: string;
}

/** What the API sends for one project's timeline. */
export interface ProjectPlanResponse extends PlanClock {
  phases: PlanPhase[];
}

/** What the API sends Home: every active project with its plan. */
export interface ProjectsOverview extends PlanClock {
  projects: Array<{ project: Project; phases: PlanPhase[] }>;
}

/** Another screen asking Projects to open a project: at a phase, and in Focus for a step to do. */
export interface ProjectOpenRequest {
  /** New for every ask, so asking for the same project twice still lands. */
  requestId: string;
  projectId: string;
  phaseId?: string | null;
  focus?: boolean;
}

/** Fired after a task changes from a project screen, so Home and the Projects list read the plan again. */
export const PROJECTS_CHANGED_EVENT = "motion:projects-changed";

/* ─── Days ───────────────────────────────────────────── */

const DAY_MS = 86_400_000;
const pad2 = (n: number) => String(n).padStart(2, "0");

function iso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return value;
}

/**
 * The "YYYY-MM-DD" a stored date falls on: a midnight-UTC value is a plain date
 * (what date inputs and KITT save), anything else is its day in `timeZone`. Null
 * when it is missing or unreadable, so one bad value can't take a screen down.
 */
export function planDayKey(value: string | Date | null | undefined, timeZone: string): string | null {
  const text = iso(value);
  if (!text || Number.isNaN(new Date(text).getTime())) return null;
  return deadlineKey(text, timeZone);
}

/** Whole days since 1970 for a key, so subtracting two never meets a clock change. */
const dayNumber = (key: string) => Date.parse(`${key}T00:00:00Z`) / DAY_MS;

/** Calendar days from one key to another: positive when `to` is later. */
export const daysBetween = (from: string, to: string) => Math.round(dayNumber(to) - dayNumber(from));

/** The key `days` after `key`. */
export function addDays(key: string, days: number): string {
  const at = new Date((dayNumber(key) + days) * DAY_MS);
  return `${at.getUTCFullYear()}-${pad2(at.getUTCMonth() + 1)}-${pad2(at.getUTCDate())}`;
}

const SHORT_DATE = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const LONG_DATE = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

/** "Mar 5" for a key; "Apr 19, 2027" with `withYear`. */
export function planDateLabel(key: string, withYear = false): string {
  return (withYear ? LONG_DATE : SHORT_DATE).format(new Date(`${key}T00:00:00Z`));
}

/** Today's key and zone. The browser's zone unless the server named the user's own. */
export function planClock(now: Date = new Date(), timeZone?: string): PlanClock {
  const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now)
    .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
  return { todayKey: `${parts.year}-${parts.month}-${parts.day}`, timeZone: zone };
}

const dayCount = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const taskCount = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;

/** "Due today", "Due tomorrow", "2 days overdue", "Due Oct 30". */
export function dueLabel(days: number, key: string): string {
  if (days < 0) return `${dayCount(-days)} overdue`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due ${planDateLabel(key)}`;
}

/** "About 10 min", "About 1 hr 30 min". Null with no estimate: none is ever made up. */
export function estimateLabel(minutes: number | null | undefined): string | null {
  if (!minutes || !Number.isFinite(minutes) || minutes <= 0) return null;
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  if (!hours) return `About ${rest} min`;
  return `About ${hours} hr${rest ? ` ${rest} min` : ""}`;
}

/* ─── Building phases from rows ─────────────────────── */

const LAST = Number.MAX_SAFE_INTEGER;
const timeOf = (value: string | null) => (value ? Date.parse(value) || LAST : LAST);

/**
 * Each project's phases, in timeline order, with their work nested under them:
 * main tasks by sort order then start, the rest by sort order then priority, as
 * the timeline always listed them. A task that loops back to its own ancestor is
 * dropped there rather than looping forever.
 */
export function buildPlanPhases(
  rows: PlanTaskRow[],
  dependencies: PlanDependencyRow[]
): Map<string, PlanPhase[]> {
  const waitingOn = new Map<string, string[]>();
  const unblocks = new Map<string, string[]>();
  for (const link of dependencies) {
    // Only unfinished work waits: a done task neither holds anything up nor is held up.
    if (link.depends_on_status !== "done") {
      waitingOn.set(link.task_id, [...(waitingOn.get(link.task_id) ?? []), link.depends_on_title]);
    }
    if (link.task_status !== "done") {
      unblocks.set(link.depends_on_id, [...(unblocks.get(link.depends_on_id) ?? []), link.task_title]);
    }
  }

  const toTask = (row: PlanTaskRow): PlanTask => ({
    id: row.id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    deadline: iso(row.deadline),
    planned_start: iso(row.planned_start),
    planned_end: iso(row.planned_end),
    estimated_minutes: row.estimated_minutes,
    description: row.description,
    source: row.source,
    source_ref: row.source_ref,
    sort_order: row.sort_order,
    waiting_on: waitingOn.get(row.id) ?? [],
    unblocks: unblocks.get(row.id) ?? [],
    subtasks: [],
  });

  const children = new Map<string, PlanTaskRow[]>();
  const mains = new Map<string, PlanTaskRow[]>();
  for (const row of rows) {
    if (row.parent_id) children.set(row.parent_id, [...(children.get(row.parent_id) ?? []), row]);
    else mains.set(row.project_id, [...(mains.get(row.project_id) ?? []), row]);
  }

  const byChildOrder = (a: PlanTaskRow, b: PlanTaskRow) => a.sort_order - b.sort_order || a.priority - b.priority;
  const nest = (row: PlanTaskRow, ancestry: Set<string>): PlanTask => {
    const task = toTask(row);
    task.subtasks = (children.get(row.id) ?? [])
      .filter((child) => !ancestry.has(child.id))
      .sort(byChildOrder)
      .map((child) => nest(child, new Set(ancestry).add(child.id)));
    return task;
  };

  const plans = new Map<string, PlanPhase[]>();
  for (const [projectId, list] of mains) {
    const phases = list
      .map((row) => nest(row, new Set([row.id])))
      .sort((a, b) => a.sort_order - b.sort_order || timeOf(a.planned_start) - timeOf(b.planned_start));
    plans.set(projectId, phases);
  }
  return plans;
}

/* ─── Reading the plan ───────────────────────────────── */

export const PLAN_TONE_LABEL: Record<PlanTone, string> = {
  complete: "Complete",
  action: "Action needed",
  attention: "Needs attention",
  on_track: "On track",
  upcoming: "Upcoming",
};

/** How strongly each tone asks for Arturo, most first. Home sorts its previews by this. */
export const PLAN_TONE_ORDER: Record<PlanTone, number> = {
  action: 0,
  attention: 1,
  on_track: 2,
  upcoming: 3,
  complete: 4,
};

/** A task to do, with what the screens say about it. */
export interface PlanStep {
  taskId: string;
  title: string;
  phaseId: string;
  phaseTitle: string;
  /** null with no deadline. */
  due: { key: string; days: number; label: string } | null;
  /** "Starts Jan 19" while the task or its phase hasn't begun. */
  starts: string | null;
  estimate: string | null;
  waitingOn: string[];
  unblocks: string[];
  /** The Gmail message an email task came from: the only tasks "Draft with AI" is offered on. */
  emailMessageId: string | null;
  notes: string | null;
}

export interface PhaseView {
  id: string;
  title: string;
  tone: PlanTone;
  /** "Needs attention", "Ready to start", "Upcoming"… */
  label: string;
  /** Why it is yellow or red, as a sentence; null when it isn't. */
  reason: string | null;
  done: number;
  total: number;
  startKey: string | null;
  endKey: string | null;
  /** The work Arturo is on now: the first unfinished phase once it has begun, or any he has started. */
  current: boolean;
  next: PlanStep | null;
  /** What comes after `next`, for Focus's "Then:". */
  then: PlanStep | null;
  /** Titles of the finished work. */
  finished: string[];
}

export interface ProjectPlanView {
  tone: PlanTone;
  label: string;
  headline: string;
  reason: string | null;
  /** Flagged items beyond the one `reason` names. */
  moreIssues: number;
  done: number;
  total: number;
  phases: PhaseView[];
  /** The next important action in the whole project. */
  next: PlanStep | null;
  /** The same status in the API's older words, for the Command rail. */
  health: Project["health"];
}

interface Issue {
  tone: "action" | "attention";
  reason: string;
  /** How far past (negative) or ahead its date is, so the most pressing leads. */
  days: number;
  taskId: string | null;
  phaseId: string | null;
  /** Tasks before phase dates before the project's own rules, on the same day. */
  kind: number;
}

const worseFirst = (a: Issue, b: Issue) =>
  (a.tone === b.tone ? 0 : a.tone === "action" ? -1 : 1) || a.days - b.days || a.kind - b.kind;

function flatten(tasks: PlanTask[]): PlanTask[] {
  return tasks.flatMap((task) => [task, ...flatten(task.subtasks)]);
}

/** A phase's countable work: everything under it, or the phase itself when nothing is. */
function workOf(phase: PlanPhase): PlanTask[] {
  const all = flatten(phase.subtasks);
  return all.length ? all : [phase];
}

const isOpen = (task: PlanTask) => task.status !== "done";

/** When an item is due. A phase that is its own only task is due when the phase ends. */
const dueValue = (task: PlanTask, phase: PlanPhase) =>
  task === phase ? (task.deadline ?? task.planned_end) : task.deadline;

function waitingClause(task: PlanTask): string {
  const [first, ...others] = task.unblocks;
  if (!first) return "";
  return `; ${first}${others.length ? ` and ${others.length} more` : ""} ${others.length ? "are" : "is"} waiting on it`;
}

/** What Arturo should know before he starts: Home, the cards and Focus all say this. */
function stepFor(
  task: PlanTask,
  phase: PlanPhase,
  clock: PlanClock,
  phaseStartKey: string | null
): PlanStep {
  const dueKey = planDayKey(dueValue(task, phase), clock.timeZone);
  const days = dueKey ? daysBetween(clock.todayKey, dueKey) : null;
  const startKey = planDayKey(task.planned_start, clock.timeZone) ?? phaseStartKey;
  return {
    taskId: task.id,
    title: task.title,
    phaseId: phase.id,
    phaseTitle: phase.title,
    due: dueKey && days !== null ? { key: dueKey, days, label: dueLabel(days, dueKey) } : null,
    starts: startKey && startKey > clock.todayKey ? `Starts ${planDateLabel(startKey)}` : null,
    estimate: estimateLabel(task.estimated_minutes),
    waitingOn: task.waiting_on,
    unblocks: task.unblocks,
    emailMessageId: task.source === "email" && task.source_ref ? task.source_ref : null,
    notes: task.description?.trim() || null,
  };
}

/**
 * The phase's work to do, in the order it should be done: tasks that can be done
 * now before ones waiting on something, the soonest due first, then plan order.
 * A task whose own sub-tasks are still open isn't one to do yet.
 */
function stepsOf(phase: PlanPhase, clock: PlanClock): PlanTask[] {
  const items = workOf(phase);
  const doable = items.filter((task) => isOpen(task) && !task.subtasks.some(isOpen));
  const dueDay = (task: PlanTask) => {
    const key = planDayKey(dueValue(task, phase), clock.timeZone);
    return key ? daysBetween(clock.todayKey, key) : LAST;
  };
  return doable
    .map((task, index) => ({ task, index }))
    .sort(
      (a, b) =>
        Number(a.task.waiting_on.length > 0) - Number(b.task.waiting_on.length > 0) ||
        dueDay(a.task) - dueDay(b.task) ||
        a.index - b.index
    )
    .map(({ task }) => task);
}

function phaseIssues(phase: PlanPhase, clock: PlanClock, endKey: string | null): Issue[] {
  const items = workOf(phase);
  const open = items.filter(isOpen);
  const issues: Issue[] = [];

  for (const task of open) {
    const key = planDayKey(dueValue(task, phase), clock.timeZone);
    if (!key) continue;
    const days = daysBetween(clock.todayKey, key);
    if (days < 0) {
      issues.push({ tone: "action", reason: `${task.title} is ${dayCount(-days)} overdue${waitingClause(task)}.`, days, taskId: task.id, phaseId: phase.id, kind: 0 });
    } else if (days <= 1) {
      issues.push({ tone: "attention", reason: `${task.title} is due ${days === 0 ? "today" : "tomorrow"}${waitingClause(task)}.`, days, taskId: task.id, phaseId: phase.id, kind: 0 });
    }
  }

  // A phase that is its own only task already said so above, by its end date.
  if (items[0] !== phase && open.length && endKey) {
    const days = daysBetween(clock.todayKey, endKey);
    const left = `with ${taskCount(open.length)} still open`;
    if (days < 0) {
      issues.push({ tone: "action", reason: `${phase.title} was planned to finish ${planDateLabel(endKey)}, ${left}.`, days, taskId: null, phaseId: phase.id, kind: 1 });
    } else if (days <= 1) {
      issues.push({ tone: "attention", reason: `${phase.title} is planned to finish ${days === 0 ? "today" : "tomorrow"}, ${left}.`, days, taskId: null, phaseId: phase.id, kind: 1 });
    }
  }
  return issues;
}

/**
 * computeHealth()'s project rules, read by calendar day: past the deadline with
 * work open; under 3 days (red) or 7 days (yellow) left with under 70% done; and
 * work more than 15 points behind the share of time used. Work is weighted by
 * estimated minutes, as it always was.
 */
function projectIssues(
  project: Pick<Project, "deadline" | "start_date">,
  work: PlanTask[],
  clock: PlanClock
): Issue[] {
  const dueKey = planDayKey(project.deadline, clock.timeZone);
  if (!work.length || !dueKey) return [];
  const startKey = planDayKey(project.start_date, clock.timeZone) ?? clock.todayKey;

  let weightedDone = 0;
  let weightedTotal = 0;
  for (const task of work) {
    const weight = task.estimated_minutes ?? 1;
    weightedTotal += weight;
    if (task.status === "done") weightedDone += weight;
  }
  const completion = weightedTotal > 0 ? weightedDone / weightedTotal : 0;
  const daysLeft = daysBetween(clock.todayKey, dueKey);
  const span = daysBetween(startKey, dueKey);
  const timeUsed = Math.max(0, Math.min(1, span > 0 ? daysBetween(startKey, clock.todayKey) / span : 0));
  const percent = `${Math.round(completion * 100)}%`;
  const open = work.filter(isOpen).length;
  const when = daysLeft === 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${dayCount(daysLeft)}`;
  const issue = (tone: Issue["tone"], reason: string, days: number): Issue => ({ tone, reason, days, taskId: null, phaseId: null, kind: 2 });

  const issues: Issue[] = [];
  if (daysLeft < 0 && completion < 1) {
    issues.push(issue("action", `The project was due ${planDateLabel(dueKey)}, with ${taskCount(open)} still open.`, daysLeft));
  } else if (daysLeft < 3 && completion < 0.7) {
    issues.push(issue("action", `The project is due ${when} with ${percent} of the work done.`, daysLeft));
  } else if (daysLeft < 7 && completion < 0.7) {
    issues.push(issue("attention", `The project is due ${when} with ${percent} of the work done.`, daysLeft));
  }
  if (completion < timeUsed - 0.15) {
    issues.push(issue("attention", `${percent} of the work is done and ${Math.round(timeUsed * 100)}% of the time has passed.`, daysLeft));
  }
  return issues;
}

/** The project's status, each phase's, and what to do next. */
export function deriveProjectPlan(
  project: Pick<Project, "status" | "deadline" | "start_date">,
  phases: PlanPhase[],
  clock: PlanClock
): ProjectPlanView {
  const projectStartKey = planDayKey(project.start_date, clock.timeZone);
  const issues: Issue[] = [];
  let firstOpenSeen = false;

  const views: PhaseView[] = phases.map((phase, index) => {
    const work = workOf(phase);
    const done = work.filter((task) => !isOpen(task)).length;
    const total = work.length;
    const startKey = planDayKey(phase.planned_start, clock.timeZone);
    const endKey = planDayKey(phase.deadline ?? phase.planned_end, clock.timeZone);
    const complete = done === total;
    const begun = (startKey ?? projectStartKey ?? clock.todayKey) <= clock.todayKey;
    const firstOpen = !complete && !firstOpenSeen;
    if (!complete) firstOpenSeen = true;
    const current = !complete && ((firstOpen && begun) || done > 0);

    const own = phaseIssues(phase, clock, endKey).sort(worseFirst);
    issues.push(...own);
    const steps = stepsOf(phase, clock);
    // A flagged task leads the phase's card: that is what the warning is about.
    const flagged = own[0]?.taskId ? steps.find((task) => task.id === own[0].taskId) : undefined;
    const ordered = flagged ? [flagged, ...steps.filter((task) => task !== flagged)] : steps;
    // After this phase's last task, the next phase's first.
    const laterPhase = phases.slice(index + 1).find((later) => stepsOf(later, clock).length > 0);
    const then = ordered[1]
      ? stepFor(ordered[1], phase, clock, startKey)
      : laterPhase
        ? stepFor(stepsOf(laterPhase, clock)[0], laterPhase, clock, planDayKey(laterPhase.planned_start, clock.timeZone))
        : null;

    let tone: PlanTone;
    let label: string;
    if (complete) [tone, label] = ["complete", "Complete"];
    else if (own[0]) [tone, label] = [own[0].tone, PLAN_TONE_LABEL[own[0].tone]];
    else if (current) [tone, label] = ["on_track", done === 0 ? "Ready to start" : "On track"];
    else [tone, label] = ["upcoming", "Upcoming"];

    return {
      id: phase.id,
      title: phase.title,
      tone,
      label,
      reason: own[0]?.reason ?? null,
      done,
      total,
      startKey,
      endKey,
      current,
      next: ordered[0] ? stepFor(ordered[0], phase, clock, startKey) : null,
      then,
      finished: work.filter((task) => !isOpen(task) && task !== phase).map((task) => task.title),
    };
  });

  const work = phases.flatMap(workOf);
  const done = work.filter((task) => !isOpen(task)).length;
  const total = work.length;

  // Arturo closed it: nothing in it is late any more. Unfinished phases say so, without an alarm.
  if (project.status === "completed") {
    const closed = views.map((view): PhaseView =>
      view.tone === "complete" ? view : { ...view, tone: "complete", label: "Closed", reason: null, current: false }
    );
    return { tone: "complete", label: "Complete", headline: "This project is complete", reason: null, moreIssues: 0, done, total, phases: closed, next: null, health: undefined };
  }

  issues.push(...projectIssues(project, work, clock));
  issues.sort(worseFirst);
  const worst = issues[0];
  const currentPhase = views.find((view) => view.current);
  const firstOpen = views.find((view) => view.tone !== "complete");
  const issuePhase = worst?.phaseId ? views.find((view) => view.id === worst.phaseId) : undefined;
  const next = issuePhase?.next ?? currentPhase?.next ?? firstOpen?.next ?? null;
  const nextLine = next ? `Next: ${next.title}${next.due ? ` · ${next.due.label}` : next.starts ? ` · ${next.starts}` : ""}.` : null;

  if (worst) {
    const severity = worst.tone === "action" ? "needs action" : "needs attention";
    return {
      tone: worst.tone,
      label: PLAN_TONE_LABEL[worst.tone],
      headline: `${issuePhase?.title ?? "This project"} ${severity}`,
      reason: worst.reason,
      moreIssues: issues.length - 1,
      done,
      total,
      phases: views,
      next,
      health: worst.tone === "action" ? "behind" : "at_risk",
    };
  }
  if (total === 0) {
    return { tone: "upcoming", label: "No tasks yet", headline: "Add a task to start planning", reason: null, moreIssues: 0, done, total, phases: views, next: null, health: "on_track" };
  }
  if (done === total) {
    return { tone: "complete", label: "All tasks done", headline: "Every task is done", reason: null, moreIssues: 0, done, total, phases: views, next: null, health: "on_track" };
  }
  if (currentPhase) {
    return { tone: "on_track", label: "On track", headline: "On track", reason: nextLine, moreIssues: 0, done, total, phases: views, next, health: "on_track" };
  }
  const startsKey = firstOpen?.startKey ?? projectStartKey;
  return {
    tone: "upcoming",
    label: "Upcoming",
    headline: "Nothing is due yet",
    reason: firstOpen && startsKey && startsKey > clock.todayKey ? `${firstOpen.title} starts ${planDateLabel(startsKey)}.` : nextLine,
    moreIssues: 0,
    done,
    total,
    phases: views,
    next,
    health: "on_track",
  };
}

/* ─── Timeline geometry ──────────────────────────────── */

export interface PlanAxis {
  startKey: string;
  endKey: string;
  dueKey: string | null;
  /** Where a key falls, 0–100, clamped to the chart. */
  percent(key: string): number;
  todayPercent: number;
  duePercent: number;
}

/**
 * The chart runs from the earliest of today, the project's start and any planned
 * start, to the deadline, or to today when the deadline has passed, so a late
 * project still shows where today is.
 */
export function planAxis(
  project: Pick<Project, "deadline" | "start_date">,
  phases: PlanPhase[],
  clock: PlanClock
): PlanAxis {
  const dueKey = planDayKey(project.deadline, clock.timeZone);
  const starts = [clock.todayKey, planDayKey(project.start_date, clock.timeZone), dueKey]
    .concat(phases.flatMap((phase) => [phase, ...flatten(phase.subtasks)]).map((task) => planDayKey(task.planned_start, clock.timeZone)))
    .filter((key): key is string => Boolean(key));
  const startKey = starts.reduce((earliest, key) => (key < earliest ? key : earliest));
  const endCandidate = dueKey && dueKey > clock.todayKey ? dueKey : clock.todayKey;
  const endKey = endCandidate > startKey ? endCandidate : addDays(startKey, 1);
  const span = Math.max(1, daysBetween(startKey, endKey));
  const percent = (key: string) => Math.max(0, Math.min(100, (daysBetween(startKey, key) / span) * 100));
  return {
    startKey,
    endKey,
    dueKey,
    percent,
    todayPercent: percent(clock.todayKey),
    duePercent: dueKey ? percent(dueKey) : 100,
  };
}

/** `count` evenly spaced dates along the axis, first and last included. */
export function axisTicks(axis: PlanAxis, count: number): Array<{ key: string; label: string; percent: number }> {
  const span = daysBetween(axis.startKey, axis.endKey);
  return Array.from({ length: count }, (_, index) => {
    const key = addDays(axis.startKey, Math.round((span * index) / Math.max(1, count - 1)));
    return { key, label: planDateLabel(key), percent: axis.percent(key) };
  });
}

/** Narrower than this, a pill's name moves to a label above it. */
export const COMPACT_PILL_PX = 152;
/** A pill never shrinks below room for its count. */
export const MIN_PILL_PX = 64;

/**
 * How wide a pill must be to show `name` whole beside its count and chevron: the padding, count
 * and chevron take about 80px, and 13px Inter averages under 7.4px a character. Generous on
 * purpose: a name too long for its pill moves above it rather than being cut off.
 */
export function pillWidthFor(name: string): number {
  return 80 + name.length * 7.4;
}

/** A pill's place in pixels, kept inside the chart, and whether its name fits in it. */
export function placePill(
  chartWidth: number,
  leftPercent: number,
  rightPercent: number,
  name = ""
): { left: number; width: number; compact: boolean } {
  const natural = Math.max(0, ((rightPercent - leftPercent) / 100) * chartWidth);
  const width = Math.min(chartWidth, Math.max(MIN_PILL_PX, natural));
  const left = Math.max(0, Math.min((leftPercent / 100) * chartWidth, chartWidth - width));
  return { left, width, compact: width < Math.max(COMPACT_PILL_PX, pillWidthFor(name)) };
}

/**
 * A phase's card under its pill: at most `maxWidth` wide, kept 8px inside the
 * chart, its connector on the pill's first 24px (or its middle, for a short one).
 */
export function placeDetail(
  chartWidth: number,
  pill: { left: number; width: number },
  maxWidth: number
): { left: number; width: number; connector: number } {
  const width = Math.max(0, Math.min(maxWidth, chartWidth - 16));
  const left = Math.max(8, Math.min(pill.left, chartWidth - width - 8));
  const connector = Math.max(12, Math.min(pill.left + Math.min(24, pill.width / 2) - left, width - 12));
  return { left, width, connector };
}
