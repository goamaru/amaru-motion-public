"use client";

import { useRouter } from "next/navigation";
import type { Project } from "@/lib/types";
import { HEALTH_CONFIG, formatCountdown } from "@/lib/projects";
import { formatDateLabel } from "@/lib/date-utils";

export function ProjectCard({ project }: { project: Project }) {
  const router = useRouter();
  const isArchived = project.status === "archived";
  const health = project.health ?? "on_track";
  const config = HEALTH_CONFIG[health];
  const countdown = isArchived ? "Archived" : formatCountdown(project.deadline);
  const totalTasks = project.total_tasks ?? 0;
  const remaining = (project.total_tasks ?? 0) - (project.done_tasks ?? 0);

  return (
    <button
      onClick={() => router.push(`/projects/${project.id}`)}
      className="group w-full text-left transition-transform hover:scale-[1.01] active:scale-[0.99]"
    >
      <article className="rounded-[22px] border border-border bg-card px-4 pb-4 pt-4 transition-colors group-hover:border-border">
        {/* Status line gradient */}
        <div
          className={`mb-3 h-[3px] rounded-full bg-gradient-to-r ${
            isArchived ? "from-border to-border/20" : config.gradientClass
          }`}
        />

        {/* Status badge — left-aligned, alone */}
        <div className="mb-3 flex items-center">
          <span
            className={`inline-flex items-center gap-[7px] rounded-full border px-[10px] py-[6px] text-[9px] font-[800] uppercase tracking-[0.1em] ${
              isArchived
                ? "border-border bg-muted text-muted-foreground"
                : `${config.bgClass} ${config.textClass}`
            }`}
          >
            <span
              className={`h-[7px] w-[7px] rounded-full ${
                isArchived ? "bg-muted-foreground/60" : config.dotClass
              }`}
            />
            {isArchived ? "Archived" : config.label}
          </span>
        </div>

        {/* Card title */}
        <h3 className="mb-1.5 text-[18px] font-[620] leading-tight tracking-[-0.03em] text-foreground">
          {project.name}
        </h3>

        {/* Due row: date left, countdown right */}
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <span className="text-[11px] text-muted-foreground">
            Due{" "}
            {formatDateLabel(project.deadline, {
              month: "short",
              day: "numeric",
            })}
          </span>
          <span
            className={`text-[20px] font-[650] tracking-[-0.04em] ${
              isArchived ? "text-muted-foreground" : config.countdownClass
            }`}
          >
            {countdown}
          </span>
        </div>

        {/* Footer */}
        <div className="border-t border-border pt-2.5 text-[11px] text-card-foreground">
          {totalTasks === 0
            ? "No tasks yet"
            : remaining > 0
            ? `${remaining} task${remaining !== 1 ? "s" : ""} remaining`
            : "All tasks cleared"}
        </div>
      </article>
    </button>
  );
}
