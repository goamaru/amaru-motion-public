"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Archive,
  ArrowLeft,
  Check,
  Crosshair,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { Project } from "@/lib/types";
import { formatCountdown } from "@/lib/projects";
import {
  daysBetween,
  planDateLabel,
  planDayKey,
  type PlanClock,
  type ProjectPlanView,
} from "@/lib/project-plan";
import { ProjectForm } from "@/components/project-form";
import { formatDateLabel, toDateInputValue } from "@/lib/date-utils";
import { ToneBadge, ToneIcon, toneClass } from "@/components/project-plan-parts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function projectToFormValues(project: Project) {
  return {
    name: project.name,
    description: project.description ?? "",
    deadline: toDateInputValue(project.deadline),
    start_date: toDateInputValue(project.start_date),
    color: project.color ?? "#4ade80",
  };
}

interface ProjectHeaderProps {
  project: Project;
  /** The plan's status, once it has loaded: the same one the timeline and Home show. */
  status?: ProjectPlanView | null;
  clock?: PlanClock | null;
  focus?: boolean;
  onToggleFocus?: () => void;
  /** Opens KITT with this project as context. Absent where KITT isn't on screen. */
  onAskKitt?: () => void;
  backLabel?: string;
  onBack?: () => void;
  onAddTask?: () => void;
  onProjectChanged?: (project: Project) => void;
  onProjectRemoved?: () => void;
}

/** "Due Apr 19, 2027", in the user's zone once the plan has said what that is. */
function dueLine(project: Project, clock: PlanClock | null | undefined): { due: string; left: string } {
  const dueKey = clock ? planDayKey(project.deadline, clock.timeZone) : null;
  if (!clock || !dueKey) {
    return { due: `Due ${formatDateLabel(project.deadline, { month: "short", day: "numeric", year: "numeric" })}`, left: formatCountdown(project.deadline) };
  }
  const days = daysBetween(clock.todayKey, dueKey);
  const unit = Math.abs(days) === 1 ? "day" : "days";
  return {
    due: `Due ${planDateLabel(dueKey, true)}`,
    left: days === 0 ? "Due today" : days < 0 ? `${-days} ${unit} overdue` : `${days} ${unit} left`,
  };
}

export function ProjectHeader({
  project: initial,
  status,
  clock,
  focus = false,
  onToggleFocus,
  onAskKitt,
  backLabel = "Back to workspace",
  onBack,
  onAddTask,
  onProjectChanged,
  onProjectRemoved,
}: ProjectHeaderProps) {
  const router = useRouter();
  const [project, setProject] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formValues, setFormValues] = useState(() => projectToFormValues(initial));

  useEffect(() => {
    if (editing) return;
    setProject(initial);
    setFormValues(projectToFormValues(initial));
  }, [editing, initial]);

  const isArchived = project.status === "archived";
  const done = status?.done ?? project.done_tasks ?? 0;
  const total = status?.total ?? project.total_tasks ?? 0;
  const { due, left } = dueLine(project, clock);
  const startKey = clock ? planDayKey(project.start_date, clock.timeZone) : null;
  const tone = status?.tone ?? project.plan_tone ?? null;
  const toneLabel = status?.label ?? project.plan_label ?? null;

  async function handleSave() {
    if (!formValues.name.trim() || !formValues.deadline || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formValues.name.trim(),
          description: formValues.description.trim() || null,
          deadline: formValues.deadline,
          start_date: formValues.start_date || undefined,
          color: formValues.color || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSaveError(data.error ?? "Failed to save project");
        return;
      }
      const updatedProject = { ...project, ...data } as Project;
      setProject(updatedProject);
      onProjectChanged?.(updatedProject);
      setEditing(false);
      router.refresh();
    } catch (error) {
      console.error("Project save failed:", error);
      setSaveError("Failed to save project");
    } finally {
      setSaving(false);
    }
  }

  async function handleStatusChange(nextStatus: Project["status"]) {
    const actionLabel = nextStatus === "archived" ? "archive" : "restore";
    const confirmed = window.confirm(
      nextStatus === "archived"
        ? `Archive "${project.name}"? It will be removed from your active project list, but all tasks and timeline data will be preserved.`
        : `Restore "${project.name}" to your active project list?`
    );
    if (!confirmed || statusUpdating) return;

    setStatusUpdating(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSaveError(data.error ?? `Failed to ${actionLabel} project`);
        return;
      }
      const updatedProject = { ...project, ...data } as Project;
      setProject(updatedProject);
      onProjectChanged?.(updatedProject);
      if (nextStatus === "archived") {
        if (onProjectRemoved) onProjectRemoved();
        else router.push("/");
      } else {
        router.refresh();
      }
    } catch (error) {
      console.error(`Project ${actionLabel} failed:`, error);
      setSaveError(`Failed to ${actionLabel} project`);
    } finally {
      setStatusUpdating(false);
    }
  }

  async function handleDelete() {
    const confirmed = window.confirm(
      `Delete "${project.name}" and all of its tasks? This cannot be undone.`
    );
    if (!confirmed || deleting) return;

    setDeleting(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        if (onProjectRemoved) onProjectRemoved();
        else router.push("/");
      } else {
        const data = await res.json().catch(() => ({}));
        setSaveError(data.error ?? "Failed to delete project");
      }
    } catch (error) {
      console.error("Project delete failed:", error);
      setSaveError("Failed to delete project");
    } finally {
      setDeleting(false);
    }
  }

  if (editing) {
    return (
      <section className="motion-detail-card overflow-hidden rounded-2xl border border-[rgba(var(--wb-neutral-rgb),0.08)]">
        <div className="border-b border-[rgba(var(--wb-neutral-rgb),0.08)] px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="whisper-heading text-[10px]">PROJECT // EDIT</p>
              <h2 className="mt-2 text-[22px] font-[620] tracking-[-0.04em] text-[var(--t1)]">
                {project.name}
              </h2>
            </div>
            <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-full border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.03)] text-[var(--t2)] hover:bg-[rgba(var(--wb-neutral-rgb),0.06)] hover:text-[var(--t1)]"
              onClick={() => {
                setSaveError(null);
                setEditing(false);
              }}
            >
              <X className="h-4 w-4" />
              <span className="sr-only">Cancel editing</span>
            </Button>
            <Button
              type="button"
              size="icon"
              className="h-8 w-8 rounded-full bg-[rgba(220,38,38,0.18)] text-[var(--t1)] hover:bg-[rgba(220,38,38,0.26)]"
              onClick={handleSave}
              disabled={!formValues.name.trim() || !formValues.deadline || saving}
            >
              <Check className="h-4 w-4" />
              <span className="sr-only">{saving ? "Saving project" : "Save project"}</span>
            </Button>
          </div>
        </div>
        </div>
        <div className="px-6 py-5">
          <ProjectForm values={formValues} onChange={setFormValues} />
        {saveError && (
            <p className="mt-4 text-xs text-[var(--red)]">{saveError}</p>
        )}
        </div>
      </section>
    );
  }

  return (
    <header className="pp-header">
      <button
        type="button"
        onClick={() => {
          if (onBack) onBack();
          else router.push("/");
        }}
        className="pp-back"
      >
        <ArrowLeft aria-hidden="true" />
        {backLabel}
      </button>

      <div className="pp-head" style={{ marginTop: 14 }}>
        <div>
          <p className="pp-eyebrow">
            {focus ? "FOCUS · ONE STEP AT A TIME" : isArchived ? "PROJECT · ARCHIVED" : project.status === "completed" ? "PROJECT · COMPLETED" : "YOUR PROJECT"}
          </p>
          <h1 className="pp-title">
            {project.name}
            <span className="pp-period">.</span>
          </h1>
          {project.description?.trim() && <p className="pp-desc">{project.description}</p>}
          <div className="pp-meta">
            <span>{due}</span>
            {!isArchived && project.status !== "completed" && <span>{left}</span>}
            <span>{total > 0 ? `${done} of ${total} tasks complete` : "No tasks yet"}</span>
            {startKey && clock && <span>{`${startKey > clock.todayKey ? "Starts" : "Started"} ${planDateLabel(startKey)}`}</span>}
          </div>
        </div>

        <div className="pp-actions">
          {isArchived ? (
            <span className="pp-badge pp-tone-complete">Archived</span>
          ) : (
            tone && toneLabel && <ToneBadge tone={tone} label={toneLabel} />
          )}
          {!isArchived && onToggleFocus && total > 0 && (
            <button type="button" className="pp-btn" onClick={onToggleFocus}>
              {focus ? <X aria-hidden="true" /> : <Crosshair aria-hidden="true" />}
              {focus ? "Exit focus" : "Focus"}
            </button>
          )}
          {onAskKitt && (
            <button type="button" className="pp-btn" onClick={onAskKitt}>
              <Sparkles aria-hidden="true" />
              KITT
            </button>
          )}
          {isArchived ? (
            <button
              type="button"
              onClick={() => handleStatusChange("active")}
              disabled={statusUpdating || deleting}
              className="pp-btn"
            >
              <RotateCcw aria-hidden="true" />
              {statusUpdating ? "Restoring" : "Restore"}
            </button>
          ) : onAddTask ? (
            <button type="button" onClick={onAddTask} className="pp-btn">
              <Plus aria-hidden="true" />
              Add task
            </button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger className="pp-icon-btn" aria-label="More project actions">
              <MoreHorizontal className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-52 rounded-xl border-[rgba(var(--wb-neutral-rgb),0.08)] bg-card p-2 text-[var(--t2)] backdrop-blur-xl"
            >
              <DropdownMenuItem
                className="rounded-lg px-2.5 py-2"
                onClick={() => {
                  setSaveError(null);
                  setEditing(true);
                }}
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit project
              </DropdownMenuItem>
              {!isArchived && (
                <DropdownMenuItem
                  className="rounded-lg px-2.5 py-2"
                  disabled={statusUpdating || deleting}
                  onClick={() => void handleStatusChange("archived")}
                >
                  <Archive className="h-3.5 w-3.5" />
                  Archive project
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator className="bg-[rgba(var(--wb-neutral-rgb),0.08)]" />
              <DropdownMenuItem
                className="rounded-lg px-2.5 py-2 text-[var(--red)] focus:bg-red-500/10 focus:text-[var(--red)]"
                disabled={deleting || statusUpdating}
                onClick={() => void handleDelete()}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deleting ? "Deleting project" : "Delete project"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {saveError && <p className="pp-error" style={{ marginTop: 10 }}>{saveError}</p>}
    </header>
  );
}

/**
 * The line under the header that says what needs Arturo and why, from the same
 * status as everything else, with the way to it. Hidden in Focus, where the
 * step itself is on screen.
 */
export function ProjectSignal({
  view,
  onOpenNext,
  onAddTask,
}: {
  view: ProjectPlanView;
  onOpenNext: () => void;
  onAddTask?: () => void;
}) {
  const more = view.moreIssues;
  const reason = [view.reason, more ? `${more} more ${more === 1 ? "item needs" : "items need"} a look.` : null]
    .filter(Boolean)
    .join(" ");
  const action = view.next
    ? { label: view.tone === "upcoming" ? "View the plan" : "Open next step", run: onOpenNext }
    : view.total === 0 && onAddTask
      ? { label: "Add task", run: onAddTask }
      : null;
  const risky = view.tone === "attention" || view.tone === "action";

  return (
    <div className={`pp-signal ${toneClass(view.tone)}`} role="status">
      <div>
        <p className="pp-signal-title">
          <ToneIcon tone={view.tone} />
          {view.headline}
        </p>
        {reason && <p>{reason}</p>}
      </div>
      {action && (
        <button type="button" className={`pp-btn${risky ? " is-primary" : ""}`} onClick={action.run}>
          {action.label}
        </button>
      )}
    </div>
  );
}
