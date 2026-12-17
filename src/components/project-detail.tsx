"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertCircle, ChevronDown, Pencil, Trash2 } from "lucide-react";
import type { Task } from "@/lib/types";
import { formatCountdown } from "@/lib/projects";
import { toggleTaskStatus, updateTask } from "@/lib/task-actions";
import { EditTaskDialog } from "@/components/edit-task-dialog";
import { AddActionMenu } from "@/components/add-action-menu";
import { formatDateLabel } from "@/lib/date-utils";
import { cn } from "@/lib/utils";

/* ─── Helpers ────────────────────────────────────────── */

function hasOpenDependencies(task: Task) {
  return (task.blocked_by ?? []).filter(
    (dep) => dep.depends_on_status !== "done"
  );
}

function flattenDescendants(tasks: Task[]): Task[] {
  return tasks.flatMap((task) => [
    task,
    ...flattenDescendants(task.subtasks ?? []),
  ]);
}

function findFirstDescendant(tasks: Task[]): Task | null {
  return flattenDescendants(tasks)[0] ?? null;
}

function updateTaskInTree(
  tasks: Task[],
  taskId: string,
  updater: (task: Task) => Task
): Task[] {
  return tasks.map((task) =>
    task.id === taskId
      ? updater(task)
      : {
          ...task,
          subtasks: task.subtasks
            ? updateTaskInTree(task.subtasks, taskId, updater)
            : task.subtasks,
        }
  );
}

function getTaskRunway(task: Pick<Task, "deadline" | "planned_end">) {
  const targetDate = task.deadline ?? task.planned_end;
  if (!targetDate) return null;

  return {
    dateLabel: formatDateLabel(targetDate, { month: "short", day: "numeric" }),
    countdownLabel: formatCountdown(targetDate),
  };
}

const TASK_STATUS_OPTIONS = [
  { value: "pending", label: "Pending" },
  { value: "scheduled", label: "Scheduled" },
  { value: "in_progress", label: "In Progress" },
  { value: "waiting", label: "Waiting" },
  { value: "done", label: "Done" },
] as const satisfies ReadonlyArray<{ value: Task["status"]; label: string }>;

const TASK_STATUS_CONFIG: Record<Task["status"], { label: string; className: string }> = {
  pending: {
    label: "Pending",
    className: "border-border/60 bg-secondary/40 text-muted-foreground",
  },
  scheduled: {
    label: "Scheduled",
    className: "border-sky-500/30 bg-sky-500/10 text-[var(--blue)]",
  },
  in_progress: {
    label: "In Progress",
    className: "border-emerald-500/30 bg-emerald-500/10 text-[var(--green)]",
  },
  waiting: {
    label: "Waiting",
    className: "border-violet-500/30 bg-violet-500/10 text-[var(--blue)]",
  },
  done: {
    label: "Done",
    className: "border-emerald-500/30 bg-emerald-500/10 text-[var(--green)]",
  },
};

function ProjectTaskNode({
  task,
  projectId,
  selectedTaskId,
  onSelectTask,
  onToggleTask,
  onSetStatus,
  onDeleteTask,
  onEditTask,
  draftValues,
  draftValue,
  onDraftChange,
  onSaveDraft,
  savingDraftId,
  availableTasks,
  onCreated,
  depth = 0,
}: {
  task: Task;
  projectId: string;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string | null) => void;
  onToggleTask: (taskId: string, done: boolean) => void;
  onSetStatus: (taskId: string, status: Task["status"]) => void;
  onDeleteTask: (taskId: string) => void;
  onEditTask: (task: Task) => void;
  draftValues: Record<string, string>;
  draftValue: string;
  onDraftChange: (taskId: string, value: string) => void;
  onSaveDraft: (task: Task) => void;
  savingDraftId: string | null;
  availableTasks: Task[];
  onCreated: () => void;
  depth?: number;
}) {
  const isSelected = selectedTaskId === task.id;
  const isDone = task.status === "done";
  const openDeps = hasOpenDependencies(task);
  const runway = getTaskRunway(task);
  const nestedSubtasks = task.subtasks ?? [];
  const status = TASK_STATUS_CONFIG[task.status];

  return (
    <div
      className={cn(
        depth > 0 && "ml-4 border-l border-border/30 pl-4",
        "space-y-[2px]"
      )}
    >
      <div
        className={cn(
          "group/task relative flex flex-col rounded-2xl border border-transparent px-4 py-3 transition-colors",
          isSelected ? "bg-secondary/40" : "hover:bg-secondary/20"
        )}
      >
        <div className="flex items-start gap-4">
          <button
            type="button"
            onClick={() => !openDeps.length && onToggleTask(task.id, !isDone)}
            disabled={openDeps.length > 0}
            className={cn(
              "relative top-[2px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-[1px] transition-all duration-300",
              isDone
                ? "border-emerald-500/80 bg-emerald-500/10 text-emerald-500/80"
                : openDeps.length
                  ? "cursor-not-allowed border-muted-foreground/20 text-transparent"
                  : "border-muted-foreground/40 hover:border-foreground/40 text-transparent"
            )}
          >
            <svg
              className={cn("h-3 w-3", isDone ? "opacity-100" : "opacity-0")}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2.5}
                d="M5 13l4 4L19 7"
              />
            </svg>
            {!isDone && (task.effective_priority ?? task.priority) <= 2 && (
              <span className="absolute -right-[2px] -top-[2px] h-1.5 w-1.5 rounded-full bg-rose-400" />
            )}
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between">
              <button
                type="button"
                className="text-left outline-none"
                onClick={() => onSelectTask(isSelected ? null : task.id)}
              >
                <p
                  className={cn(
                    "text-[15px] font-[450] tracking-[-0.01em] transition-colors",
                    isDone
                      ? "text-muted-foreground/60 line-through"
                      : "text-foreground/90 group-hover/task:text-foreground"
                  )}
                >
                  {task.title}
                </p>
              </button>

              <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity duration-200 group-hover/task:opacity-100">
                <button
                  type="button"
                  onClick={() => onEditTask(task)}
                  className="rounded-full p-2 text-muted-foreground/60 transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteTask(task.id)}
                  className="rounded-full p-2 text-muted-foreground/60 transition-colors hover:bg-rose-500/10 hover:text-[var(--red)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger
                  className={cn(
                    "rounded-full border px-3 py-1 text-[11px] font-medium transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    status.className
                  )}
                >
                  {status.label}
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="w-40 rounded-xl border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[var(--hub-card)] text-[var(--t2)] backdrop-blur-xl"
                >
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Status</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      value={task.status}
                      onValueChange={(value) => onSetStatus(task.id, value as Task["status"])}
                    >
                      {TASK_STATUS_OPTIONS.map((option) => (
                        <DropdownMenuRadioItem
                          key={option.value}
                          value={option.value}
                          className="rounded-md"
                        >
                          {option.label}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {!isSelected && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                {task.description?.trim() && (
                  <p className="line-clamp-1 max-w-[60%] text-[13px] text-muted-foreground/70">
                    {task.description}
                  </p>
                )}

                {runway && (
                  <span className="text-[11px] text-muted-foreground/50">
                    {runway.dateLabel}
                  </span>
                )}

                {!isDone && runway && (
                  <span className="text-[11px] text-muted-foreground/58">
                    {runway.countdownLabel}
                  </span>
                )}
              </div>
            )}

            {isSelected && (
              <div className="mt-4 animate-in slide-in-from-top-2 fade-in duration-200">
                <div className="space-y-6">
                  {runway && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-border/60 bg-secondary/40 px-3 py-1 text-[11px] text-foreground/80">
                        Due {runway.dateLabel}
                      </span>
                      {!isDone && (
                        <span className="rounded-full border border-border/60 bg-secondary/40 px-3 py-1 text-[11px] text-foreground/80">
                          {runway.countdownLabel}
                        </span>
                      )}
                    </div>
                  )}

                  {openDeps.length > 0 && (
                    <div>
                      <p className="text-[13px] text-[var(--red)]/80">
                        Waiting on: {openDeps.map((d) => d.depends_on_title).join(", ")}
                      </p>
                    </div>
                  )}

                  <div className="space-y-2">
                    <p className="text-[12px] font-medium uppercase tracking-wide text-muted-foreground/60">
                      Notes & Drafts
                    </p>
                    <Textarea
                      value={draftValue}
                      onChange={(e) => onDraftChange(task.id, e.target.value)}
                      placeholder="Write working notes or email drafts here..."
                      className="min-h-[120px] resize-none rounded-xl border-0 bg-secondary/30 px-4 py-3 text-[14px] leading-relaxed text-foreground/90 shadow-none placeholder:text-muted-foreground/40 transition-colors focus-visible:bg-secondary/50 focus-visible:ring-1 focus-visible:ring-foreground/10"
                    />
                  </div>

                  {nestedSubtasks.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-[12px] font-medium uppercase tracking-wide text-muted-foreground/60">
                        Subtasks
                      </p>
                      <div className="space-y-1">
                        {nestedSubtasks.map((subtask) => (
                          <ProjectTaskNode
                            key={subtask.id}
                            task={subtask}
                            projectId={projectId}
                            selectedTaskId={selectedTaskId}
                            onSelectTask={onSelectTask}
                            onToggleTask={onToggleTask}
                            onSetStatus={onSetStatus}
                            onDeleteTask={onDeleteTask}
                            onEditTask={onEditTask}
                            draftValues={draftValues}
                            draftValue={draftValues[subtask.id] ?? ""}
                            onDraftChange={onDraftChange}
                            onSaveDraft={onSaveDraft}
                            savingDraftId={savingDraftId}
                            availableTasks={availableTasks}
                            onCreated={onCreated}
                            depth={depth + 1}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2">
                    <AddActionMenu
                      variant="bubble"
                      parentId={task.id}
                      projectId={projectId}
                      currentTaskId={task.id}
                      availableTasks={availableTasks.filter((candidate) => candidate.id !== task.id)}
                      onCreated={onCreated}
                    />
                    <Button
                      type="button"
                      className="h-8 rounded-full px-5 text-[12px] font-medium transition-all"
                      variant={draftValue === (task.description ?? "") ? "secondary" : "default"}
                      onClick={() => onSaveDraft(task)}
                      disabled={
                        savingDraftId === task.id ||
                        draftValue === (task.description ?? "")
                      }
                    >
                      {savingDraftId === task.id ? "Saving..." : "Save Notes"}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── Component ──────────────────────────────────────── */

export function ProjectDetail({
  projectId,
  refreshToken = 0,
  onDataChanged,
}: {
  projectId: string;
  refreshToken?: number;
  onDataChanged?: () => void;
}) {
  const [mainTasks, setMainTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedMainId, setExpandedMainId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingDraftId, setSavingDraftId] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);

  const fetchTasks = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/tasks`);
      if (!res.ok) {
        setError("Failed to load tasks");
        return;
      }
      const tasks = (await res.json()) as Task[];
      setError(null);
      setMainTasks(tasks);
      setDrafts((current) => {
        const next = { ...current };
        for (const mt of tasks) {
          for (const sub of flattenDescendants(mt.subtasks ?? [])) {
            if (next[sub.id] === undefined) next[sub.id] = sub.description ?? "";
          }
        }
        return next;
      });
      setExpandedMainId((c) => {
        if (c && tasks.some((t) => t.id === c)) return c;
        return tasks[0]?.id ?? null;
      });
      setSelectedTaskId((c) => {
        if (c && tasks.some((t) => flattenDescendants(t.subtasks ?? []).some((s) => s.id === c))) {
          return c;
        }
        return findFirstDescendant(tasks.flatMap((task) => task.subtasks ?? []))?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tasks");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks, refreshToken]);

  const allSubtasks = useMemo(
    () => mainTasks.flatMap((mt) => flattenDescendants(mt.subtasks ?? [])),
    [mainTasks]
  );
  const countableTasks = useMemo(
    () => (allSubtasks.length > 0 ? allSubtasks : mainTasks),
    [allSubtasks, mainTasks]
  );
  const openTaskCount = useMemo(
    () => countableTasks.filter((task) => task.status !== "done").length,
    [countableTasks]
  );
  const handleStructureChanged = useCallback(() => {
    fetchTasks();
    onDataChanged?.();
  }, [fetchTasks, onDataChanged]);

  async function handleToggle(taskId: string, done: boolean) {
    setError(null);
    const ok = await toggleTaskStatus(taskId, done);
    if (!ok) {
      setError("Failed to update task");
      fetchTasks();
      return;
    }

    await fetchTasks();
    onDataChanged?.();
  }

  async function handleSetStatus(taskId: string, status: Task["status"]) {
    setError(null);
    const ok = await updateTask(taskId, { status });
    if (!ok) {
      setError("Failed to update task");
      fetchTasks();
      return;
    }

    await fetchTasks();
    onDataChanged?.();
  }

  function toggleMainTask(mt: Task) {
    setExpandedMainId((c) => {
      if (c === mt.id) {
        setSelectedTaskId(null);
        return null;
      }
      setSelectedTaskId((prev) => prev ?? findFirstDescendant(mt.subtasks ?? [])?.id ?? null);
      return mt.id;
    });
  }

  async function deleteSubtask(taskId: string) {
    const confirmed = window.confirm("Delete this task?");
    if (!confirmed) return;
    try {
      setError(null);
      const res = await fetch(`/api/tasks/${taskId}`, { method: "DELETE" });
      if (!res.ok) {
        throw new Error("Failed to delete task");
      }
      await fetchTasks();
      onDataChanged?.();
    } catch {
      setError("Failed to delete task");
      fetchTasks();
    }
  }

  async function saveDraft(task: Task) {
    const draft = drafts[task.id] ?? "";
    setSavingDraftId(task.id);
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: draft }),
      });
      if (!res.ok) throw new Error("Failed to save draft");
      setMainTasks((current) =>
        current.map((mt) => ({
          ...mt,
          subtasks: mt.subtasks
            ? updateTaskInTree(mt.subtasks, task.id, (subtask) => ({
                ...subtask,
                description: draft,
              }))
            : mt.subtasks,
        }))
      );
    } catch (err) {
      console.error(err);
      setError("Failed to save notes");
    } finally {
      setSavingDraftId(null);
    }
  }

  return (
    <section className="motion-detail-card overflow-hidden rounded-[28px] border border-[rgba(var(--wb-neutral-rgb),0.08)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(var(--wb-neutral-rgb),0.08)] px-6 py-4">
        <div>
          <p className="whisper-heading text-[10px]">DETAIL // TASKS</p>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--t3)]">
            Track tasks, notes, and anything blocking progress.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.03)] px-3 py-1 text-[10px] font-light uppercase tracking-[0.16em] text-[var(--t3)]">
            {openTaskCount} open
          </span>
          <span className="rounded-full border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.03)] px-3 py-1 text-[10px] font-light uppercase tracking-[0.16em] text-[var(--t3)]">
            {countableTasks.length} total
          </span>
        </div>
      </div>

      <div className="px-6 pb-6 pt-5">
        {loading ? (
          <div className="space-y-8">
            {Array.from({ length: 2 }).map((_, i) => (
              <div key={i} className="space-y-4">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-5 w-48 rounded-md bg-muted/60" />
                  <Skeleton className="h-4 w-6 rounded-md bg-muted/40" />
                </div>
                <div className="ml-2 space-y-4">
                  {Array.from({ length: 2 }).map((_, j) => (
                    <div key={j} className="flex gap-4">
                      <Skeleton className="h-5 w-5 rounded-full bg-muted/60" />
                      <div className="space-y-2 flex-1">
                        <Skeleton className="h-4 w-64 rounded-md bg-muted/60" />
                        <Skeleton className="h-3 w-40 rounded-md bg-muted/40" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex min-h-[140px] items-center justify-center">
            <div className="flex items-center gap-2 rounded-2xl border border-red-500/10 bg-red-500/[0.04] px-4 py-3 text-sm text-red-500/80">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          </div>
        ) : mainTasks.length === 0 ? (
          <div className="flex min-h-[140px] flex-col items-center justify-center gap-2 rounded-[20px] border border-dashed border-[rgba(var(--wb-neutral-rgb),0.12)] bg-[rgba(var(--wb-neutral-rgb),0.02)] px-5 py-8">
            <p className="text-[15px] font-medium text-[var(--t2)]">No tasks yet</p>
            <p className="text-[13px] text-[var(--t3)]">
              Create a main task in the timeline to begin.
            </p>
          </div>
        ) : (
          <div className="space-y-12">
            {mainTasks.map((mainTask) => {
              const isExpanded = expandedMainId === mainTask.id;
              const subtasks = mainTask.subtasks ?? [];
              const activeTasks = subtasks.filter((t) => t.status !== "done");
              const doneTasks = subtasks.filter((t) => t.status === "done");
              const displayTasks = showCompleted ? subtasks : activeTasks;
              const runway = getTaskRunway(mainTask);

              return (
                <div key={mainTask.id} className="relative">
                  {/* Section header */}
                  <div className="group mb-4 flex items-center gap-2">
                    <button
                      type="button"
                      className="flex items-center gap-3 text-left outline-none"
                      onClick={() => toggleMainTask(mainTask)}
                    >
                      <ChevronDown
                        className={cn(
                          "h-4 w-4 shrink-0 text-muted-foreground/40 transition-transform duration-300 hover:text-foreground/80",
                          !isExpanded && "-rotate-90"
                        )}
                      />
                      <div className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-baseline gap-3">
                          <h2 className="text-[22px] font-[500] tracking-tight text-foreground/90">
                            {mainTask.title}
                          </h2>
                          <span className="text-[13px] text-muted-foreground/50">
                            {subtasks.length === 0
                              ? mainTask.status === "done"
                                ? "Done"
                                : "1 active"
                              : `${activeTasks.length} active`}
                          </span>
                        </div>
                        {runway && (
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground/55">
                            <span>{runway.dateLabel}</span>
                            <span>{runway.countdownLabel}</span>
                          </div>
                        )}
                      </div>
                    </button>
                    
                    <div className="ml-auto opacity-0 transition-opacity group-hover:opacity-100">
                      <AddActionMenu
                        parentId={mainTask.id}
                        projectId={projectId}
                        availableTasks={allSubtasks.filter((t) => t.parent_id === mainTask.id)}
                        onCreated={handleStructureChanged}
                      />
                    </div>
                  </div>

                  {/* Expanded task list */}
                  {isExpanded && (
                    <div className="pl-7">
                      {subtasks.length === 0 ? (
                        <div className="py-4 text-[14px] text-muted-foreground/50">
                          No tasks under this section.
                        </div>
                      ) : (
                        <div className="space-y-[2px]">
                          {displayTasks.map((task) => (
                            <ProjectTaskNode
                              key={task.id}
                              task={task}
                              projectId={projectId}
                              selectedTaskId={selectedTaskId}
                              onSelectTask={setSelectedTaskId}
                              onToggleTask={handleToggle}
                              onSetStatus={handleSetStatus}
                              onDeleteTask={deleteSubtask}
                              onEditTask={setEditingTask}
                              draftValues={drafts}
                              draftValue={drafts[task.id] ?? ""}
                              onDraftChange={(taskId, value) =>
                                setDrafts((current) => ({
                                  ...current,
                                  [taskId]: value,
                                }))
                              }
                              onSaveDraft={(taskToSave) => saveDraft(taskToSave)}
                              savingDraftId={savingDraftId}
                              availableTasks={allSubtasks}
                              onCreated={handleStructureChanged}
                            />
                          ))}

                          {/* Footer: show completed */}
                          <div className="flex items-center pt-4 opacity-50 transition-opacity hover:opacity-100">
                            {doneTasks.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setShowCompleted((c) => !c)}
                                className="text-[12px] text-[var(--t3)] transition-colors hover:text-[var(--t2)]"
                              >
                                {showCompleted
                                  ? "Hide completed tasks"
                                  : `Show ${doneTasks.length} completed task${doneTasks.length === 1 ? "" : "s"}`}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {editingTask && (
          <EditTaskDialog
            task={editingTask}
            open={!!editingTask}
            onOpenChange={(open) => {
              if (!open) setEditingTask(null);
            }}
            onSaved={handleStructureChanged}
            allTasks={allSubtasks}
          />
        )}
      </div>
    </section>
  );
}
