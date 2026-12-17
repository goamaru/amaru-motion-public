"use client";

/* Pieces the project timeline, Focus and Home's previews draw alike, so a phase
   looks and reads the same wherever it shows. Colours come from the .pp-tone-*
   classes in project-plan.css. */

import type { CSSProperties } from "react";
import { CalendarDays, CheckCheck, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import {
  planAxis,
  planDayKey,
  type PlanClock,
  type PlanPhase,
  type PlanTone,
  type ProjectPlanView,
} from "@/lib/project-plan";
import type { Project } from "@/lib/types";

export const toneClass = (tone: PlanTone) => `pp-tone-${tone}`;

/** Colour is never the only cue: every tone has its own icon too. */
export function ToneIcon({ tone }: { tone: PlanTone }) {
  if (tone === "action") return <CircleAlert aria-hidden="true" />;
  if (tone === "attention") return <TriangleAlert aria-hidden="true" />;
  if (tone === "upcoming") return <CalendarDays aria-hidden="true" />;
  if (tone === "complete") return <CheckCheck aria-hidden="true" />;
  return <CircleCheck aria-hidden="true" />;
}

export function ToneBadge({ tone, label }: { tone: PlanTone; label: string }) {
  return (
    <span className={`pp-badge ${toneClass(tone)}`}>
      <ToneIcon tone={tone} />
      {label}
    </span>
  );
}

/** Up to a dozen tasks, a segment each; past that, one bar that fills. Finished tasks, never time passed. */
export const SEGMENT_LIMIT = 12;

export function PlanSegments({ done, total, className = "pp-segments" }: { done: number; total: number; className?: string }) {
  if (total > SEGMENT_LIMIT) {
    return (
      <span className={`${className} is-bar`} aria-hidden="true">
        <i className="is-done" style={{ width: `${(done / total) * 100}%` }} />
      </span>
    );
  }
  return (
    <span className={className} aria-hidden="true">
      {Array.from({ length: total }, (_, index) => (
        <i key={index} className={index < done ? "is-done" : undefined} />
      ))}
    </span>
  );
}

const MINI_ROWS = 6;

/**
 * A project's timeline in miniature: the same phases, places and colours as its
 * own page, a segment per task, and today's line. Dated phases only; the count
 * of the rest is said below it.
 */
export function MiniTimeline({
  project,
  phases,
  view,
  clock,
  label,
}: {
  project: Pick<Project, "deadline" | "start_date">;
  phases: PlanPhase[];
  view: ProjectPlanView;
  clock: PlanClock;
  label: string;
}) {
  const axis = planAxis(project, phases, clock);
  const placed = phases
    .map((phase, index) => ({ phase, status: view.phases[index] }))
    .filter(({ phase }) => phase.planned_start && phase.planned_end);
  const shown = placed.slice(0, MINI_ROWS);
  const hidden = phases.length - shown.length;

  return (
    <div className={`pp-mini ${toneClass(view.tone)}`} role="img" aria-label={label}>
      {axis.todayPercent > 0 && axis.todayPercent < 100 && <div className="pp-today" style={{ left: `${axis.todayPercent}%` }} />}
      {shown.map(({ phase, status }) => {
        const left = axis.percent(planDayKey(phase.planned_start, clock.timeZone) ?? axis.startKey);
        const right = axis.percent(planDayKey(phase.planned_end, clock.timeZone) ?? axis.endKey);
        // Room for its segments, kept inside the box.
        const width = Math.max(right - left, 9);
        const style: CSSProperties = { left: `${Math.min(left, 100 - width)}%`, width: `${width}%` };
        return (
          <div key={phase.id} className="pp-mini-row">
            <span className={`pp-mini-bar ${toneClass(status.tone)}`} style={style}>
              {Array.from({ length: Math.min(status.total, SEGMENT_LIMIT) }, (_, index) => (
                <i key={index} className={index < Math.round((status.done / status.total) * Math.min(status.total, SEGMENT_LIMIT)) ? "is-done" : undefined} />
              ))}
            </span>
          </div>
        );
      })}
      {hidden > 0 && <p className="pp-mini-more">{`${hidden} more ${hidden === 1 ? "phase" : "phases"} in the project`}</p>}
    </div>
  );
}
