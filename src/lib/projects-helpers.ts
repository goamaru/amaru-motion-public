/**
 * Pure display helpers for the Projects screen
 * (src/components/workbench/projects-panel.tsx). No React, no I/O.
 *
 * Status and task counts come from @/lib/project-plan, which the API routes run
 * (src/app/api/projects/route.ts). Everything here is presentation-only: turning
 * the fields those routes compute into the strings/percentages the row renders.
 */
import type { PlanTone, Project } from "./types";
import { formatDateLabel, isValidDateInput } from "./date-utils";

/**
 * The Projects list's status pill. It shows the same status as the project's own
 * timeline, header and Home preview, all from deriveProjectPlan() in
 * @/lib/project-plan, which the API sends as `plan_tone`: On track (green),
 * Needs attention (amber), Action needed (red), Upcoming (blue), and Done for a
 * completed project or one whose every task is finished.
 */
export type ProjectStatusPill = "on-track" | "needs-you" | "at-risk" | "upcoming" | "done";

export interface ProjectStatusMeta {
  label: string;
  /** A ready-to-use CSS colour value, e.g. "var(--green)". */
  color: string;
}

export const PROJECT_STATUS_META: Record<ProjectStatusPill, ProjectStatusMeta> = {
  "on-track": { label: "On track", color: "var(--green)" },
  "needs-you": { label: "Action needed", color: "var(--red)" },
  "at-risk": { label: "Needs attention", color: "var(--amber)" },
  upcoming: { label: "Upcoming", color: "var(--blue)" },
  done: { label: "Done", color: "var(--green)" },
};

const PILL_FOR_TONE: Record<PlanTone, ProjectStatusPill> = {
  action: "needs-you",
  attention: "at-risk",
  on_track: "on-track",
  upcoming: "upcoming",
  complete: "done",
};

/**
 * The pill for a project. A completed project is Done whatever its tasks say.
 * Otherwise `plan_tone` decides; a payload without it (an older API answer) falls
 * back to `health`: behind is Action needed, at_risk Needs attention, and
 * anything else — on_track, undefined, an unknown value — On track.
 */
export function deriveProjectStatusPill(
  project: Pick<Project, "status" | "health" | "plan_tone">
): ProjectStatusPill {
  if (project.status === "completed") return "done";
  if (project.plan_tone && project.plan_tone in PILL_FOR_TONE) return PILL_FOR_TONE[project.plan_tone];
  if (project.health === "behind") return "needs-you";
  if (project.health === "at_risk") return "at-risk";
  return "on-track";
}

/**
 * Progress percentage for the row's "NN%" label and its bar fill.
 *
 * Guards the divide-by-zero a brand-new project (0 tasks) would otherwise
 * hit: 0 tasks reads as 0%, never `NaN%` and never a false 100%. Also
 * clamps to [0, 100] and treats non-finite/negative input as 0, so a bad
 * `done_tasks`/`total_tasks` pair from the API can never leak a broken
 * number into the UI (nothing here fails silently).
 */
export function computeProjectProgress(done: number, total: number): number {
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  if (safeTotal === 0) return 0;

  const safeDone = Number.isFinite(done) ? Math.max(0, done) : 0;
  const pct = Math.round((safeDone / safeTotal) * 100);
  return Math.min(100, Math.max(0, pct));
}

/**
 * "Due Sep 12" from a raw deadline, or "No deadline" when it's missing or
 * unparseable. `Project.deadline` is typed as a required string, but this
 * stays defensive at the runtime boundary (API responses aren't
 * type-checked) — the same "No deadline" fallback copy right-panel.tsx's
 * Command rail already uses for the identical case, so the two screens
 * read consistently.
 */
export function humanizeProjectDeadline(deadline: string | null | undefined): string {
  if (!deadline || !isValidDateInput(deadline)) return "No deadline";
  return `Due ${formatDateLabel(deadline, { month: "short", day: "numeric" })}`;
}

/**
 * The row's sub-line. The source mock reads "{client} · next: {milestone}"
 * (README.md screen 4) — but neither a client nor a milestone field exists
 * on the real Project (db/migrations/002-projects.sql has no such columns;
 * see the Project interface in ./types). Rather than invent them, this
 * pairs the two real signals the API actually returns: the project's own
 * free-text `description` (when the user set one) and its task-completion
 * count — the same "N of M tasks complete" copy the Command rail already
 * shows in the identical no-better-data case
 * (src/components/workbench/right-panel.tsx). When both are present they
 * join with the same " · " the source uses, keeping the row's rhythm.
 */
export function buildProjectSubline(
  project: Pick<Project, "description">,
  done: number,
  total: number
): string {
  const taskCopy =
    total > 0 ? `${done} of ${total} task${total === 1 ? "" : "s"} complete` : "No tasks yet";
  const description = project.description?.trim();
  return description ? `${description} · ${taskCopy}` : taskCopy;
}
