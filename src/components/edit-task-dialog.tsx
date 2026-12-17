"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { GitBranch, Mail, X } from "lucide-react";
import { PRIORITY_LABELS, type Task, type TaskDependency, type UpdateTaskInput } from "@/lib/types";
import { addDependency, removeDependency } from "@/lib/task-actions";
import { toDateInputValue } from "@/lib/date-utils";
import { cn } from "@/lib/utils";
import { TaskLinkedEmails } from "./task-linked-emails";

const PRIORITY_CONFIG = {
  1: { label: PRIORITY_LABELS[1], color: "bg-red-500/15 text-red-400 border-red-500/30" },
  2: { label: PRIORITY_LABELS[2], color: "bg-orange-500/15 text-orange-400 border-orange-500/30" },
  3: { label: PRIORITY_LABELS[3], color: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30" },
  4: { label: PRIORITY_LABELS[4], color: "bg-muted text-muted-foreground border-border" },
} as const;

const TASK_STATUS_OPTIONS = [
  { value: "pending", label: "Pending" },
  { value: "scheduled", label: "Scheduled" },
  { value: "in_progress", label: "In Progress" },
  { value: "waiting", label: "Waiting" },
  { value: "done", label: "Done" },
] as const satisfies ReadonlyArray<{ value: Task["status"]; label: string }>;

const SECTION_CLASS_NAME =
  "rounded-[22px] border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.02)] p-4";
const FIELD_LABEL_CLASS_NAME =
  "text-[10px] font-medium uppercase tracking-[0.18em] text-[rgba(255,255,255,0.42)]";
const FIELD_INPUT_CLASS_NAME =
  "h-11 rounded-[16px] border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 text-[15px] text-[rgba(255,255,255,0.84)] placeholder:text-[rgba(255,255,255,0.28)]";
const FIELD_TEXTAREA_CLASS_NAME =
  "rounded-[18px] border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 py-3 text-[15px] leading-6 text-[rgba(255,255,255,0.84)] placeholder:text-[rgba(255,255,255,0.28)]";
const FIELD_SELECT_TRIGGER_CLASS_NAME =
  "h-11 w-full rounded-[16px] border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 text-[15px] text-[rgba(255,255,255,0.84)] data-placeholder:text-[rgba(255,255,255,0.28)]";
const FIELD_SELECT_CONTENT_CLASS_NAME =
  "rounded-[18px] border border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,14,0.98)] text-[rgba(255,255,255,0.84)]";

function isTaskStatus(value: string | null): value is Task["status"] {
  return TASK_STATUS_OPTIONS.some((option) => option.value === value);
}

export function EditTaskDialog({
  task,
  open,
  onOpenChange,
  onSaved,
  allTasks,
  overlayClassName,
}: {
  task: Task;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  allTasks: Task[];
  /** Classes for the dim backdrop behind the box, added to its own. */
  overlayClassName?: string;
}) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [title, setTitle] = useState(task.title);
  const [titleExpanded, setTitleExpanded] = useState(false);
  const [description, setDescription] = useState(task.description ?? "");
  const [priority, setPriority] = useState(String(task.priority));
  const [status, setStatus] = useState<Task["status"]>(task.status);
  const [estimatedMinutes, setEstimatedMinutes] = useState(
    task.estimated_minutes ? String(task.estimated_minutes) : ""
  );
  const [deadline, setDeadline] = useState(toDateInputValue(task.deadline));
  const [plannedStart, setPlannedStart] = useState(toDateInputValue(task.planned_start));
  const [plannedEnd, setPlannedEnd] = useState(toDateInputValue(task.planned_end));
  const [project, setProject] = useState(task.project ?? "");
  const [deps, setDeps] = useState<TaskDependency[]>(task.blocked_by ?? []);
  const [depError, setDepError] = useState<string | null>(null);
  const [depSelectKey, setDepSelectKey] = useState(0);
  const depsChangedRef = useRef(false);

  useEffect(() => {
    setTitle(task.title);
    setTitleExpanded(false);
    setDescription(task.description ?? "");
    setPriority(String(task.priority));
    setStatus(task.status);
    setEstimatedMinutes(task.estimated_minutes ? String(task.estimated_minutes) : "");
    setDeadline(toDateInputValue(task.deadline));
    setPlannedStart(toDateInputValue(task.planned_start));
    setPlannedEnd(toDateInputValue(task.planned_end));
    setProject(task.project ?? "");
    setDeps(task.blocked_by ?? []);
    setDepError(null);
    setSaveError(null);
    depsChangedRef.current = false;
  }, [open, task]);

  async function handleAddDep(dependsOnId: string) {
    setDepError(null);
    const result = await addDependency(task.id, dependsOnId);
    if (!result.ok) {
      setDepError(result.error ?? "Failed to add dependency");
      return;
    }

    const depTask = allTasks.find((candidate) => candidate.id === dependsOnId);
    setDeps((previous) => [
      ...previous,
      {
        id: crypto.randomUUID(),
        task_id: task.id,
        depends_on_id: dependsOnId,
        depends_on_title: depTask?.title ?? "Unknown",
        depends_on_status: depTask?.status ?? "pending",
        created_at: new Date().toISOString(),
      },
    ]);
    depsChangedRef.current = true;
    setDepSelectKey((current) => current + 1);
  }

  async function handleRemoveDep(dependsOnId: string) {
    setDepError(null);
    await removeDependency(task.id, dependsOnId);
    setDeps((previous) => previous.filter((dependency) => dependency.depends_on_id !== dependsOnId));
    depsChangedRef.current = true;
  }

  const depIds = new Set(deps.map((dependency) => dependency.depends_on_id));
  const availableTasks = allTasks.filter(
    (candidate) => candidate.id !== task.id && candidate.parent_id !== task.id && !depIds.has(candidate.id)
  );
  const normalizedTitle = title.replace(/\s+/g, " ").trim();
  const selectedPriorityLabel =
    PRIORITY_LABELS[Number(priority) as 1 | 2 | 3 | 4] ?? PRIORITY_LABELS[4];

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!normalizedTitle || saving) return;

    setSaving(true);
    setSaveError(null);

    try {
      const body: UpdateTaskInput = {
        title: normalizedTitle,
        description: description.trim() || undefined,
        priority: Number(priority) as 1 | 2 | 3 | 4,
        status,
        estimated_minutes: estimatedMinutes ? Number(estimatedMinutes) : undefined,
        deadline: deadline || undefined,
        planned_start: plannedStart || null,
        planned_end: plannedEnd || null,
        project: project.trim() || undefined,
      };

      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();

      if (!response.ok) {
        setSaveError(data.error ?? "Failed to update");
        return;
      }

      depsChangedRef.current = false;
      onOpenChange(false);
      onSaved();
    } catch (error) {
      console.error("Edit task error:", error);
      setSaveError("Failed to update");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen && depsChangedRef.current) {
          depsChangedRef.current = false;
          onSaved();
        }
        onOpenChange(isOpen);
      }}
    >
      <DialogContent
        showCloseButton={false}
        overlayClassName={overlayClassName}
        className="flex min-w-0 flex-col h-[min(860px,calc(100dvh-2rem))] w-[calc(100vw-2rem)] max-w-none gap-0 overflow-hidden rounded-[26px] border border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,14,0.96)] p-0 text-[rgba(255,255,255,0.84)] sm:w-[min(720px,calc(100vw-4rem))] sm:max-w-none"
      >
        <DialogHeader className="min-w-0 shrink-0 border-b border-[rgba(255,255,255,0.08)] px-5 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <DialogTitle className="text-[15px] font-light tracking-[0.18em] text-[rgba(255,255,255,0.70)]">
                EDIT TASK
              </DialogTitle>
              <DialogDescription className="mt-1 text-[12px] text-[rgba(255,255,255,0.38)]">
                Adjust the title, schedule, and blockers without leaving the workbench.
              </DialogDescription>
              {task.source === "email" && (
                <Badge
                  variant="outline"
                  className="mt-2 gap-1.5 rounded-full border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.14em] text-[rgba(255,255,255,0.52)]"
                >
                  <Mail className="h-3 w-3" aria-hidden />
                  Created from email
                </Badge>
              )}
            </div>
            <DialogClose
              render={
                <button
                  type="button"
                  className="shrink-0 rounded-full p-1.5 text-[rgba(255,255,255,0.42)] transition-colors hover:bg-[rgba(255,255,255,0.05)] hover:text-[rgba(255,255,255,0.78)]"
                />
              }
            >
              <X className="h-4 w-4" />
              <span className="sr-only">Close</span>
            </DialogClose>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="workbench-scroll min-w-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="space-y-4">
              <section className={SECTION_CLASS_NAME}>
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="edit-title" className={FIELD_LABEL_CLASS_NAME}>
                      Title
                    </Label>
                    <button
                      type="button"
                      onClick={() => setTitleExpanded((current) => !current)}
                      className="rounded-full border border-[rgba(255,255,255,0.08)] px-3 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-[rgba(255,255,255,0.46)] transition-colors hover:border-[rgba(255,255,255,0.14)] hover:text-[rgba(255,255,255,0.74)]"
                    >
                      {titleExpanded ? "Compact title" : "Expand title"}
                    </button>
                  </div>
                  <Textarea
                    id="edit-title"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    autoFocus
                    spellCheck={false}
                    placeholder="What needs to happen?"
                    className={cn(
                      FIELD_TEXTAREA_CLASS_NAME,
                      "resize-y overflow-y-auto font-medium tracking-[-0.02em]",
                      titleExpanded ? "min-h-[160px] max-h-[320px]" : "min-h-[88px] max-h-[180px]"
                    )}
                  />
                  <p className="text-[11px] text-[rgba(255,255,255,0.36)]">
                    Long titles wrap here. Drag the corner to resize or use the expand toggle.
                  </p>
                </div>
              </section>

              <TaskLinkedEmails taskId={task.id} sourceMessageId={task.source === "email" ? task.source_ref : null}
                missingOriginal={task.source === "email" && !task.source_ref} />
              <section className={SECTION_CLASS_NAME}>
                <div className="space-y-3">
                  <Label htmlFor="edit-desc" className={FIELD_LABEL_CLASS_NAME}>
                    Description
                  </Label>
                  <Textarea
                    id="edit-desc"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="Add details, notes, context..."
                    className={cn(
                      FIELD_TEXTAREA_CLASS_NAME,
                      "min-h-[120px] max-h-[260px] resize-y overflow-y-auto"
                    )}
                  />
                </div>
              </section>

              <section className={SECTION_CLASS_NAME}>
                <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.18em] text-[rgba(255,255,255,0.35)]">
                  Planning
                </div>
                <p className="mb-3 text-[12px] text-[rgba(255,255,255,0.38)]">
                  Use due date for normal day-to-day tasks. Timeline dates are optional and mainly for project bars.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label className={FIELD_LABEL_CLASS_NAME}>Priority</Label>
                    <Select value={priority} onValueChange={(value) => { if (value !== null) setPriority(value); }}>
                      <SelectTrigger className={FIELD_SELECT_TRIGGER_CLASS_NAME}>
                        <SelectValue>{selectedPriorityLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectContent className={FIELD_SELECT_CONTENT_CLASS_NAME}>
                        <SelectItem value="1">{PRIORITY_LABELS[1]}</SelectItem>
                        <SelectItem value="2">{PRIORITY_LABELS[2]}</SelectItem>
                        <SelectItem value="3">{PRIORITY_LABELS[3]}</SelectItem>
                        <SelectItem value="4">{PRIORITY_LABELS[4]}</SelectItem>
                      </SelectContent>
                    </Select>
                    {task.priority_escalated && task.effective_priority && (
                      <p className="text-[11px] text-sky-300/80">
                        Auto-escalates to {PRIORITY_LABELS[task.effective_priority]} at the current due date.
                      </p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="edit-est" className={FIELD_LABEL_CLASS_NAME}>
                      Duration (min)
                    </Label>
                    <Input
                      id="edit-est"
                      type="number"
                      min="5"
                      step="5"
                      value={estimatedMinutes}
                      onChange={(event) => setEstimatedMinutes(event.target.value)}
                      placeholder="30"
                      className={FIELD_INPUT_CLASS_NAME}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="edit-deadline" className={FIELD_LABEL_CLASS_NAME}>
                      Due date
                    </Label>
                    <Input
                      id="edit-deadline"
                      type="date"
                      value={deadline}
                      onChange={(event) => setDeadline(event.target.value)}
                      className={FIELD_INPUT_CLASS_NAME}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label className={FIELD_LABEL_CLASS_NAME}>Status</Label>
                    <Select
                      value={status}
                      onValueChange={(value) => {
                        if (isTaskStatus(value)) setStatus(value);
                      }}
                    >
                      <SelectTrigger className={FIELD_SELECT_TRIGGER_CLASS_NAME}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className={FIELD_SELECT_CONTENT_CLASS_NAME}>
                        {TASK_STATUS_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="sm:col-span-2 pt-1 text-[10px] font-medium uppercase tracking-[0.18em] text-[rgba(255,255,255,0.32)]">
                    Timeline Window (Optional)
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="edit-start" className={FIELD_LABEL_CLASS_NAME}>
                      Timeline start
                    </Label>
                    <Input
                      id="edit-start"
                      type="date"
                      value={plannedStart}
                      onChange={(event) => setPlannedStart(event.target.value)}
                      className={FIELD_INPUT_CLASS_NAME}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="edit-end" className={FIELD_LABEL_CLASS_NAME}>
                      Timeline end
                    </Label>
                    <Input
                      id="edit-end"
                      type="date"
                      value={plannedEnd}
                      onChange={(event) => setPlannedEnd(event.target.value)}
                      className={FIELD_INPUT_CLASS_NAME}
                    />
                  </div>

                  <p className="sm:col-span-2 text-[11px] text-[rgba(255,255,255,0.34)]">
                    Leave these blank unless this task needs a project planning span.
                  </p>
                </div>
              </section>

              <section className={SECTION_CLASS_NAME}>
                <div className="space-y-3">
                  <Label htmlFor="edit-project" className={FIELD_LABEL_CLASS_NAME}>
                    Project
                  </Label>
                  <Input
                    id="edit-project"
                    value={project}
                    onChange={(event) => setProject(event.target.value)}
                    placeholder="Optional"
                    className={FIELD_INPUT_CLASS_NAME}
                  />
                </div>
              </section>

              <section className={SECTION_CLASS_NAME}>
                <div className="space-y-3">
                  <Label className={cn(FIELD_LABEL_CLASS_NAME, "flex items-center gap-1.5")}>
                    <GitBranch className="h-3.5 w-3.5" />
                    Blocked by
                  </Label>

                  {deps.length > 0 && (
                    <div className="flex max-h-[132px] flex-wrap gap-2 overflow-y-auto pr-1">
                      {deps.map((dependency) => (
                        <Badge
                          key={dependency.depends_on_id}
                          variant="outline"
                          className="rounded-full border-yellow-500/30 bg-yellow-500/[0.08] py-1 pl-3 pr-1.5 text-[11px] text-yellow-300"
                        >
                          {dependency.depends_on_title}
                          <button
                            type="button"
                            onClick={() => handleRemoveDep(dependency.depends_on_id)}
                            className="ml-1 rounded-full p-1 transition-colors hover:bg-yellow-500/20"
                            aria-label={`Remove dependency ${dependency.depends_on_title}`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  )}

                  {availableTasks.length > 0 && (
                    <Select
                      key={depSelectKey}
                      onValueChange={(value: string | null) => { if (value) handleAddDep(value); }}
                    >
                      <SelectTrigger className={cn(FIELD_SELECT_TRIGGER_CLASS_NAME, "text-[rgba(255,255,255,0.62)]")}>
                        <SelectValue placeholder="Add a blocking task..." />
                      </SelectTrigger>
                      <SelectContent className={cn(FIELD_SELECT_CONTENT_CLASS_NAME, "max-h-64")}>
                        {availableTasks.map((candidate) => (
                          <SelectItem key={candidate.id} value={candidate.id}>
                            <span className="flex items-center gap-2">
                              <span className={`text-[10px] font-semibold ${PRIORITY_CONFIG[candidate.priority].color.split(" ")[1]}`}>
                                {PRIORITY_CONFIG[candidate.priority].label}
                              </span>
                              <span className="line-clamp-1">{candidate.title}</span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}

                  {deps.length === 0 && availableTasks.length === 0 && (
                    <p className="text-[12px] text-[rgba(255,255,255,0.38)]">No other tasks to depend on.</p>
                  )}

                  {depError && (
                    <p className="text-[12px] text-red-300">{depError}</p>
                  )}
                </div>
              </section>
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-stretch justify-between gap-3 border-t border-[rgba(255,255,255,0.08)] px-5 py-4 sm:flex-row sm:items-center">
            <div className="min-w-0 text-[12px] text-[rgba(255,255,255,0.38)]">
              {saveError ? <span className="text-red-300">{saveError}</span> : "Save your task changes below."}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <DialogClose
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    className="rounded-full border border-[rgba(255,255,255,0.08)] px-4 text-[rgba(255,255,255,0.72)] hover:bg-[rgba(255,255,255,0.04)]"
                  >
                    Cancel
                  </Button>
                }
              />
              <Button type="submit" disabled={!normalizedTitle || saving} className="rounded-full px-5">
                {saving ? "Saving..." : "Save Changes"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
