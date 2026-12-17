"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { MiniTimeline, ToneBadge, ToneIcon, toneClass } from "@/components/project-plan-parts";
import {
  deriveProjectPlan,
  planDateLabel,
  planDayKey,
  PLAN_TONE_ORDER,
  PROJECTS_CHANGED_EVENT,
  type PlanPhase,
  type PlanStep,
  type ProjectPlanView,
  type ProjectsOverview,
} from "@/lib/project-plan";
import type { Project } from "@/lib/types";

/** What Home asks Projects to open: a project, at a phase, in Focus for a step to do. */
export interface HomeProjectOpen {
  projectId: string;
  phaseId?: string | null;
  focus?: boolean;
}

export interface HomeProjectEntry {
  project: Project;
  phases: PlanPhase[];
  view: ProjectPlanView;
}

const PREVIEWS_SHOWN = 4;

/**
 * Every active project with its status, most in need of Arturo first, read with
 * the same deriveProjectPlan() the project's own page uses. Loaded when Home
 * opens, on Home's refresh and the briefing's (a project's next step can be the
 * task just marked done on Home), and when a project screen changes a task —
 * only when `enabled`, i.e. when Home can open a project.
 */
export function useProjectsOverview(enabled = true) {
  const [overview, setOverview] = useState<ProjectsOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const call = ++latest.current;
    try {
      const res = await fetch("/api/projects/overview");
      const body = (await res.json().catch(() => null)) as ProjectsOverview | null;
      if (!res.ok || !Array.isArray(body?.projects)) throw new Error("Projects unavailable");
      if (call === latest.current) {
        setOverview(body);
        setFailed(false);
      }
    } catch {
      if (call === latest.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const refresh = () => void load();
    window.addEventListener("amaru:home-refresh", refresh);
    window.addEventListener("amaru:briefing-refresh", refresh);
    window.addEventListener(PROJECTS_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener("amaru:home-refresh", refresh);
      window.removeEventListener("amaru:briefing-refresh", refresh);
      window.removeEventListener(PROJECTS_CHANGED_EVENT, refresh);
    };
  }, [enabled, load]);

  const entries = useMemo<HomeProjectEntry[]>(() => {
    if (!overview) return [];
    return overview.projects
      .map(({ project, phases }) => ({ project, phases, view: deriveProjectPlan(project, phases, overview) }))
      .sort((a, b) => PLAN_TONE_ORDER[a.view.tone] - PLAN_TONE_ORDER[b.view.tone]);
  }, [overview]);

  const retry = useCallback(() => {
    setFailed(false);
    void load();
  }, [load]);

  return { overview, entries, failed, retry };
}

/** "Outreach · Due tomorrow · About 10 min": where the step is and what is known about it. */
function stepLine(step: PlanStep, extra?: string): string {
  return [extra, step.phaseTitle, step.due?.label ?? step.starts, step.estimate].filter(Boolean).join(" · ");
}

/**
 * Your day's project line: the one project step that matters most right now,
 * why, and when it's due. "Take the next step" opens that task in Focus.
 */
export function HomeProjectStep({
  entries,
  onOpenProject,
}: {
  entries: HomeProjectEntry[];
  onOpenProject: (open: HomeProjectOpen) => void;
}) {
  const lead = entries.find((entry) => entry.view.next);
  if (!lead?.view.next) return null;
  const { project, view } = lead;
  const step = view.next!;
  const risky = view.tone === "attention" || view.tone === "action";

  return (
    <section className={`home-project-step pp-scope ${toneClass(view.tone)}`} aria-label="Next project step">
      <div>
        <span className="home-project-icon">
          <ToneIcon tone={view.tone} />
        </span>
        <div>
          <small>{risky ? `NEXT PROJECT STEP · ${view.label.toUpperCase()}` : "NEXT PROJECT STEP"}</small>
          <strong>{step.title}</strong>
          <p>{stepLine(step, project.name)}</p>
          {risky && view.reason && <p>{view.reason}</p>}
        </div>
      </div>
      <button
        type="button"
        className={`pp-btn${risky ? " is-primary" : ""}`}
        onClick={() => onOpenProject({ projectId: project.id, phaseId: step.phaseId, focus: true })}
      >
        Take the next step
      </button>
    </section>
  );
}

function nextHeading(view: ProjectPlanView): string {
  if (view.tone === "attention" || view.tone === "action") return "NEEDS YOUR ATTENTION";
  if (view.tone === "upcoming") return "COMING UP";
  if (view.tone === "complete") return "ALL DONE";
  return "NEXT STEP";
}

/** A project in miniature: its status, its timeline with each phase's progress, and what's next. */
function ProjectPreview({
  entry,
  timeZone,
  todayKey,
  onOpenProject,
}: {
  entry: HomeProjectEntry;
  timeZone: string;
  todayKey: string;
  onOpenProject: (open: HomeProjectOpen) => void;
}) {
  const { project, phases, view } = entry;
  const dueKey = planDayKey(project.deadline, timeZone);
  const step = view.next;
  const summary = `${project.name}: ${view.label}, ${view.done} of ${view.total} tasks complete${step ? `, next ${step.title} in ${step.phaseTitle}` : ""}`;

  return (
    <article className={`pp-card ${toneClass(view.tone)}`}>
      <div>
        <ToneBadge tone={view.tone} label={view.label} />
      </div>
      <h3>{project.name}</h3>
      <div className="pp-meta">
        {dueKey && <span>{`Due ${planDateLabel(dueKey)}`}</span>}
        <span>{view.total > 0 ? `${view.done}/${view.total} complete` : "No tasks yet"}</span>
      </div>
      {phases.length > 0 && <MiniTimeline project={project} phases={phases} view={view} clock={{ timeZone, todayKey }} label={summary} />}
      <div className="pp-card-next">
        <small>{nextHeading(view)}</small>
        {step ? step.title : view.headline}
        {step && <p>{stepLine(step)}</p>}
      </div>
      <button
        type="button"
        className="pp-btn"
        onClick={() => onOpenProject({ projectId: project.id, phaseId: step?.phaseId ?? null })}
        aria-label={`Open project ${project.name}`}
      >
        Open project
        <ArrowUpRight aria-hidden="true" />
      </button>
    </article>
  );
}

/** Home's projects: the ones that need Arturo first, each a preview that opens where the work is. */
export function HomeProjects({
  overview,
  entries,
  failed,
  onRetry,
  onOpenProject,
  onOpenProjects,
}: {
  overview: ProjectsOverview | null;
  entries: HomeProjectEntry[];
  failed: boolean;
  onRetry: () => void;
  onOpenProject: (open: HomeProjectOpen) => void;
  onOpenProjects?: () => void;
}) {
  if (!overview) {
    return failed ? (
      <section className="home-projects pp-scope" aria-label="Your projects">
        <p className="home-projects-note" role="status">
          {"Couldn't load your projects."}
          <button type="button" onClick={onRetry}>Try again</button>
        </p>
      </section>
    ) : null;
  }
  if (entries.length === 0) return null;
  const shown = entries.slice(0, PREVIEWS_SHOWN);
  const more = entries.length - shown.length;

  return (
    <section className="home-projects pp-scope" aria-label="Your projects">
      <div className="home-projects-head">
        <div>
          <h2>
            Your projects<span className="pp-period">.</span>
          </h2>
          <p>See what needs you, before opening a project.</p>
        </div>
        {onOpenProjects && (
          <button type="button" className="home-link" onClick={onOpenProjects}>
            {more > 0 ? `All ${entries.length} projects` : "All projects"}
            <ChevronRight size={12} aria-hidden="true" />
          </button>
        )}
      </div>
      {failed && (
        <p className="home-projects-note" role="status">
          {"Couldn't refresh your projects. Showing what loaded last."}
          <button type="button" onClick={onRetry}>Try again</button>
        </p>
      )}
      <div className="home-project-grid">
        {shown.map((entry) => (
          <ProjectPreview
            key={entry.project.id}
            entry={entry}
            timeZone={overview.timeZone}
            todayKey={overview.todayKey}
            onOpenProject={onOpenProject}
          />
        ))}
      </div>
    </section>
  );
}
