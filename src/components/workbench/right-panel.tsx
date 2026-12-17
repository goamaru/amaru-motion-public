"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Hourglass,
  Loader2,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { PRIORITY_LABELS, type Task } from "@/lib/types";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EditTaskDialog } from "@/components/edit-task-dialog";
import { CreateProjectDialog } from "@/components/create-project-dialog";
import { daysUntil, formatCountdown } from "@/lib/projects";
import { formatDateLabel } from "@/lib/date-utils";
import { cn } from "@/lib/utils";

type TaskFilter = "all" | "today" | "client";

interface ProjectSummary {
  id: string;
  name: string;
  status: string;
  health: string;
  color: string;
  deadline: string | null;
  total_tasks: number;
  done_tasks: number;
}

/** Shown when a composer is submitted with the title box still empty. */
const MISSING_TITLE_HINT =
  "Add a title above — “Notes or context” is only extra detail.";
const MISSING_SUBTASK_TITLE_HINT =
  "Name the subtask above — “Notes or context” is only extra detail.";

/** Ledger semantics: green = on track, amber = at risk, ember = needs you. */
const HEALTH_CONFIG: Record<string, { label: string; color: string }> = {
  on_track: { label: "On track", color: "var(--green)" },
  at_risk: { label: "At risk", color: "var(--amber)" },
  behind: { label: "Needs you", color: "var(--wb-accent)" },
  completed: { label: "Done", color: "var(--green)" },
};

function getCountdown(deadline: string | null): { days: number; label: string } | null {
  if (!deadline) return null;
  const days = daysUntil(deadline);
  return { days, label: formatCountdown(deadline) };
}

function flattenTasks(tasks: Task[]): Task[] {
  return tasks.flatMap((task) => [
    task,
    ...flattenTasks(task.subtasks ?? []),
  ]);
}

function buildTaskTree(tasks: Task[]): Task[] {
  const nodes = new Map<string, Task>();
  const roots: Task[] = [];

  for (const task of tasks) {
    nodes.set(task.id, { ...task, subtasks: [] });
  }

  for (const task of tasks) {
    const node = nodes.get(task.id);
    if (!node) continue;

    if (task.parent_id && nodes.has(task.parent_id)) {
      const parent = nodes.get(task.parent_id);
      if (!parent) continue;
      parent.subtasks = [...(parent.subtasks ?? []), node];
      continue;
    }

    roots.push(node);
  }

  return roots;
}

function filterTaskTree(tasks: Task[], predicate: (task: Task) => boolean): Task[] {
  return tasks.flatMap((task) => {
    const filteredSubtasks = filterTaskTree(task.subtasks ?? [], predicate);
    if (!predicate(task) && filteredSubtasks.length === 0) {
      return [];
    }

    return [{ ...task, subtasks: filteredSubtasks }];
  });
}

export function RightPanel({ collapsed, onToggle }: { collapsed?: boolean; onToggle?: () => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [loading, setLoading] = useState(true);
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [showAddTask, setShowAddTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDescription, setNewTaskDescription] = useState("");
  const [newTaskDeadline, setNewTaskDeadline] = useState("");
  const [newTaskEstimate, setNewTaskEstimate] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState(3);
  const [addingTask, setAddingTask] = useState(false);
  const [subtaskParentId, setSubtaskParentId] = useState<string | null>(null);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [subtaskDescription, setSubtaskDescription] = useState("");
  const [subtaskDeadline, setSubtaskDeadline] = useState("");
  const [subtaskEstimate, setSubtaskEstimate] = useState("");
  const [subtaskPriority, setSubtaskPriority] = useState(3);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAddDetails, setShowAddDetails] = useState(false);
  // Why a submit was refused. The title box sits above the composer, so it is
  // easy to write the whole task into "Notes or context" and leave it blank.
  const [composerHint, setComposerHint] = useState<string | null>(null);
  const [subtaskHint, setSubtaskHint] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const subtaskTitleInputRef = useRef<HTMLInputElement>(null);

  // An empty rail because a fetch failed looks exactly like an empty rail
  // because there is nothing to do. Say which one it is.
  const fetchData = useCallback(async () => {
    try {
      const [tasksRes, projectsRes] = await Promise.all([
        fetch("/api/tasks?flat=true"),
        fetch("/api/projects"),
      ]);

      if (!tasksRes.ok) throw new Error(`Failed to load tasks (${tasksRes.status})`);
      if (!projectsRes.ok) throw new Error(`Failed to load projects (${projectsRes.status})`);

      const [taskData, projectData] = await Promise.all([
        tasksRes.json() as Promise<Task[]>,
        projectsRes.json() as Promise<ProjectSummary[]>,
      ]);

      setTasks(buildTaskTree(taskData));
      setProjects(projectData);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load the rail");
    } finally {
      setLoading(false);
    }
  }, []);

  /** Every write goes through here so a failed one can never pass unnoticed. */
  async function mutate(
    request: () => Promise<Response>,
    failure: string
  ): Promise<boolean> {
    try {
      const res = await request();
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `${failure} (${res.status})`);
      }
      setError(null);
      await fetchData();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : failure);
      return false;
    }
  }

  async function toggleTaskDone(taskId: string) {
    await mutate(
      () =>
        fetch(`/api/tasks/${taskId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "done" }),
        }),
      "Failed to complete the task"
    );
  }

  async function deleteTask(taskId: string) {
    await mutate(
      () => fetch(`/api/tasks/${taskId}`, { method: "DELETE" }),
      "Failed to delete the task"
    );
  }

  async function setTaskPriority(taskId: string, priority: 1 | 2 | 3 | 4) {
    await mutate(
      () =>
        fetch(`/api/tasks/${taskId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ priority }),
        }),
      "Failed to change the priority"
    );
  }

  /**
   * A blank title used to leave the button inert, which read as "the button is
   * broken". Say what is missing and put the cursor where it belongs.
   */
  function attemptCreateTask() {
    if (!newTaskTitle.trim()) {
      setComposerHint(MISSING_TITLE_HINT);
      titleInputRef.current?.focus();
      return;
    }
    setComposerHint(null);
    void createTask();
  }

  function attemptCreateSubtask(parentTask: Task) {
    if (!subtaskTitle.trim()) {
      setSubtaskHint(MISSING_SUBTASK_TITLE_HINT);
      subtaskTitleInputRef.current?.focus();
      return;
    }
    setSubtaskHint(null);
    void createSubtask(parentTask);
  }

  async function createTask() {
    if (!newTaskTitle.trim() || addingTask) return;
    setAddingTask(true);
    try {
      const created = await mutate(
        () =>
          fetch("/api/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: newTaskTitle.trim(),
              description: newTaskDescription.trim() || undefined,
              deadline: newTaskDeadline || undefined,
              estimated_minutes: newTaskEstimate ? Number(newTaskEstimate) : undefined,
              priority: newTaskPriority,
              status: "pending",
            }),
          }),
        "Failed to add the task"
      );

      if (created) {
        setNewTaskTitle("");
        setNewTaskDescription("");
        setNewTaskDeadline("");
        setNewTaskEstimate("");
        setNewTaskPriority(3);
        setShowAddTask(false);
        setShowAddDetails(false);
      }
    } finally {
      setAddingTask(false);
    }
  }

  function toggleTaskExpanded(taskId: string) {
    setExpandedTaskIds((current) => ({
      ...current,
      [taskId]: !current[taskId],
    }));
  }

  function openSubtaskComposer(taskId: string) {
    setExpandedTaskIds((current) => ({
      ...current,
      [taskId]: true,
    }));
    setSubtaskParentId(taskId);
    setSubtaskTitle("");
    setSubtaskDescription("");
    setSubtaskDeadline("");
    setSubtaskEstimate("");
    setSubtaskPriority(3);
    setSubtaskHint(null);
  }

  function closeSubtaskComposer() {
    setSubtaskParentId(null);
    setSubtaskTitle("");
    setSubtaskDescription("");
    setSubtaskDeadline("");
    setSubtaskEstimate("");
    setSubtaskPriority(3);
    setSubtaskHint(null);
  }

  async function createSubtask(parentTask: Task) {
    if (!subtaskTitle.trim() || addingSubtask) return;
    setAddingSubtask(true);
    try {
      const created = await mutate(
        () =>
          fetch("/api/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: subtaskTitle.trim(),
              description: subtaskDescription.trim() || undefined,
              deadline: subtaskDeadline || undefined,
              estimated_minutes: subtaskEstimate ? Number(subtaskEstimate) : undefined,
              priority: subtaskPriority,
              parent_id: parentTask.id,
              project_id: parentTask.project_id ?? undefined,
              project: parentTask.project ?? undefined,
            }),
          }),
        "Failed to add the subtask"
      );

      if (created) closeSubtaskComposer();
    } finally {
      setAddingSubtask(false);
    }
  }

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    const handleRefresh = () => {
      void fetchData();
    };

    window.addEventListener("amaru:tasks-updated", handleRefresh);
    return () => {
      window.removeEventListener("amaru:tasks-updated", handleRefresh);
    };
  }, [fetchData]);

  const flatTasks = flattenTasks(tasks);
  const filteredTasks = filterTaskTree(tasks, (task) => {
    if (task.status === "done") return false;
    if (filter === "today") {
      if (!task.deadline) return false;
      const today = new Date().toISOString().slice(0, 10);
      return task.deadline.slice(0, 10) === today;
    }
    if (filter === "client") {
      return task.project?.toLowerCase().includes("client") || task.category === "client";
    }
    return true;
  });
  const visibleTaskCount = flattenTasks(filteredTasks).length;
  const activeProjects = projects.filter((p) => p.status === "active");

  /** Priority pills, deadline + estimate — shared by the task and subtask composers. */
  function renderComposerFields(
    values: {
      description: string;
      deadline: string;
      estimate: string;
      priority: number;
    },
    set: {
      description: (v: string) => void;
      deadline: (v: string) => void;
      estimate: (v: string) => void;
      priority: (v: number) => void;
    }
  ) {
    return (
      <>
        <Textarea
          value={values.description}
          onChange={(event) => set.description(event.target.value)}
          placeholder="Notes or context…"
          className="ff-field mt-2 min-h-[62px] text-[12px]"
        />
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Input
            type="date"
            value={values.deadline}
            onChange={(event) => set.deadline(event.target.value)}
            className="ff-field text-[12px] [color-scheme:inherit]"
          />
          <Input
            type="number"
            min="5"
            step="5"
            value={values.estimate}
            onChange={(event) => set.estimate(event.target.value)}
            placeholder="Duration (min)"
            className="ff-field text-[12px]"
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {[1, 2, 3, 4].map((priority) => (
            <button
              key={priority}
              type="button"
              onClick={() => set.priority(priority)}
              className={cn(
                "cmd-pri",
                `p${priority}`,
                values.priority !== priority && "is-muted"
              )}
              aria-pressed={values.priority === priority}
            >
              {PRIORITY_LABELS[priority] ?? PRIORITY_LABELS[4]}
            </button>
          ))}
        </div>
      </>
    );
  }

  function renderSubtaskComposer(parentTask: Task) {
    return (
      <div className="cmd-composer">
        <div className="cmd-rail-label">Add subtask</div>
        <Input
          ref={subtaskTitleInputRef}
          type="text"
          placeholder={`Subtask under ${parentTask.title}…`}
          value={subtaskTitle}
          onChange={(event) => {
            setSubtaskTitle(event.target.value);
            if (subtaskHint) setSubtaskHint(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") attemptCreateSubtask(parentTask);
          }}
          className="ff-field mt-2 text-[12.5px]"
          autoFocus
        />
        {renderComposerFields(
          {
            description: subtaskDescription,
            deadline: subtaskDeadline,
            estimate: subtaskEstimate,
            priority: subtaskPriority,
          },
          {
            description: setSubtaskDescription,
            deadline: setSubtaskDeadline,
            estimate: setSubtaskEstimate,
            priority: setSubtaskPriority,
          }
        )}
        {subtaskHint && (
          <p className="cmd-composer-hint" role="alert">
            {subtaskHint}
          </p>
        )}
        <div className="cmd-composer-bar">
          <button type="button" className="cmd-task-act" onClick={closeSubtaskComposer} aria-label="Cancel">
            <X />
          </button>
          <button
            type="button"
            className="cmd-composer-add"
            onClick={() => attemptCreateSubtask(parentTask)}
            disabled={addingSubtask}
            aria-disabled={!subtaskTitle.trim()}
          >
            {addingSubtask && <Loader2 className="h-3 w-3 animate-spin" />}
            Add subtask
          </button>
        </div>
      </div>
    );
  }

  function renderTaskTree(taskList: Task[], depth = 0): React.ReactNode {
    return taskList.map((task) => {
      const displayPriority = task.effective_priority ?? task.priority;
      const isOverdue = Boolean(
        task.deadline && new Date(task.deadline + "T23:59:59") < new Date()
      );
      const isWaiting = task.status === "waiting";
      const visibleSubtaskCount = flattenTasks(task.subtasks ?? []).length;
      const canExpand = visibleSubtaskCount > 0;
      const hoverLabel = task.description
        ? `${task.title}\n\n${task.description}`
        : task.title;
      const isExpanded =
        subtaskParentId === task.id ||
        (filter !== "all" && canExpand) ||
        Boolean(expandedTaskIds[task.id]);

      return (
        <div key={task.id}>
          <div
            className={cn(
              "cmd-task",
              isOverdue && "is-overdue",
              isWaiting && "is-waiting"
            )}
          >
            {canExpand ? (
              <button
                type="button"
                className="cmd-task-twist"
                onClick={() => toggleTaskExpanded(task.id)}
                title={isExpanded ? "Collapse subtasks" : "Expand subtasks"}
                aria-expanded={isExpanded}
              >
                {isExpanded ? <ChevronDown /> : <ChevronRight />}
              </button>
            ) : (
              <span className="cmd-task-twist is-empty" />
            )}

            {isWaiting ? (
              <span className="cmd-check is-waiting" title="Waiting">
                <Hourglass />
              </span>
            ) : (
              <button
                type="button"
                className="cmd-check"
                onClick={() => void toggleTaskDone(task.id)}
                title="Mark done"
                aria-label={`Mark "${task.title}" done`}
              >
                <Check />
              </button>
            )}

            <div className="cmd-task-body">
              <div className="cmd-task-row">
                <button
                  type="button"
                  className="cmd-task-text"
                  onClick={() => setEditingTask(task)}
                  title={hoverLabel}
                >
                  {task.title}
                </button>

                <DropdownMenu>
                  <DropdownMenuTrigger
                    className={cn("cmd-pri", `p${displayPriority}`)}
                    title="Change priority"
                  >
                    {PRIORITY_LABELS[displayPriority] ?? PRIORITY_LABELS[4]}
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-36 rounded-xl border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-surface-rgb),0.92)] text-[var(--t2)] backdrop-blur-xl"
                  >
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>Priority</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={String(task.priority)}
                        onValueChange={(value) =>
                          void setTaskPriority(task.id, Number(value) as 1 | 2 | 3 | 4)
                        }
                      >
                        {[1, 2, 3, 4].map((level) => (
                          <DropdownMenuRadioItem
                            key={level}
                            value={String(level)}
                            className="rounded-md"
                          >
                            {PRIORITY_LABELS[level] ?? PRIORITY_LABELS[4]}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              <div className="cmd-task-meta">
                {task.source === "email" && <span className="email-source">Email</span>}
                {isWaiting && <span>Waiting</span>}
                {isOverdue && !isWaiting && <span className="od">Overdue</span>}
                {depth > 0 && <span>Subtask</span>}
                {task.project_id && task.project && <span>{task.project}</span>}
                {task.deadline && (
                  <span className={cn(isOverdue && "od")}>{formatDue(task.deadline)}</span>
                )}
                {task.estimated_minutes ? <span>{task.estimated_minutes}m</span> : null}
                {visibleSubtaskCount > 0 && (
                  <span>
                    {visibleSubtaskCount} subtask{visibleSubtaskCount !== 1 ? "s" : ""}
                  </span>
                )}
                {task.priority_escalated && (
                  <span>Auto {PRIORITY_LABELS[displayPriority] ?? PRIORITY_LABELS[4]}</span>
                )}
              </div>
            </div>

            <div className="cmd-task-actions">
              <button
                type="button"
                className="cmd-task-act"
                onClick={() => openSubtaskComposer(task.id)}
                title="Add subtask"
                aria-label="Add subtask"
              >
                <Plus />
              </button>
              <button
                type="button"
                className="cmd-task-act is-danger"
                onClick={() => void deleteTask(task.id)}
                title="Delete task"
                aria-label={`Delete "${task.title}"`}
              >
                <Trash2 />
              </button>
            </div>
          </div>

          {(isExpanded || subtaskParentId === task.id) && (
            <div className="cmd-subtasks">
              {subtaskParentId === task.id && renderSubtaskComposer(task)}
              {task.subtasks && task.subtasks.length > 0 && renderTaskTree(task.subtasks, depth + 1)}
            </div>
          )}
        </div>
      );
    });
  }

  if (collapsed) {
    return (
      <aside className="wb-right animate-in fade-in duration-200 flex w-10 flex-col items-center border-l border-[rgba(var(--wb-neutral-rgb),0.04)] bg-[rgba(var(--wb-neutral-rgb),0.01)] py-4">
        <button
          className="icon-btn"
          onClick={onToggle}
          title="Expand panel"
          aria-label="Expand panel"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
      </aside>
    );
  }

  return (
    <aside className="wb-right animate-in fade-in duration-300">
      <div className="cmd-rail scroll">
        {/* ══ TASKS ══ */}
        <div className="cmd-rail-head">
          <div className="cmd-rail-title">
            <span className="cmd-rail-label">Tasks</span>
            {visibleTaskCount > 0 && (
              <span className="cmd-rail-count">{visibleTaskCount}</span>
            )}
          </div>
          <div className="cmd-rail-tools">
            <div className="cmd-filters">
              {(["all", "today", "client"] as TaskFilter[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={cn("cmd-filter", filter === f && "active")}
                  onClick={() => setFilter(f)}
                  aria-pressed={filter === f}
                >
                  {f === "client" ? "#client" : f.charAt(0).toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
            {onToggle && (
              <button
                type="button"
                className="cmd-rail-btn"
                onClick={onToggle}
                title="Hide"
                aria-label="Hide panel"
              >
                <ChevronRight />
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="cmd-error" role="alert">
            <AlertCircle />
            <span>{error}</span>
            <button type="button" onClick={() => void fetchData()}>
              Retry
            </button>
          </div>
        )}

        <div className="cmd-tasks">
          {loading ? (
            <>
              {[1, 2, 3].map((i) => (
                <div key={i} className="cmd-rail-skel animate-pulse" />
              ))}
            </>
          ) : visibleTaskCount === 0 ? (
            <p className="cmd-rail-empty">
              {filter === "all" ? "No active tasks." : "Nothing matches this filter."}
            </p>
          ) : (
            renderTaskTree(filteredTasks)
          )}
        </div>

        {/* "+ Add a task" — a row, not a dashed box. Enter files it straight
            away; the chevron opens the notes/date/estimate/priority fields. */}
        <div className="cmd-addtask">
          <span className="plus">+</span>
          <input
            ref={titleInputRef}
            type="text"
            placeholder="Add a task…"
            value={newTaskTitle}
            onChange={(e) => {
              setNewTaskTitle(e.target.value);
              if (composerHint) setComposerHint(null);
            }}
            onFocus={() => setShowAddTask(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter") attemptCreateTask();
              if (e.key === "Escape") {
                setShowAddTask(false);
                setShowAddDetails(false);
                setComposerHint(null);
              }
            }}
            aria-label="Add a task"
          />
          {addingTask && <Loader2 className="h-3 w-3 animate-spin" />}
          <button
            type="button"
            className="cmd-task-act is-always"
            onClick={() => {
              setShowAddTask(true);
              setShowAddDetails((v) => !v);
            }}
            title={showAddDetails ? "Hide details" : "Add details"}
            aria-expanded={showAddDetails}
            aria-label="Add details"
          >
            {showAddDetails ? <ChevronDown /> : <ChevronRight />}
          </button>
        </div>

        {showAddTask && showAddDetails && (
          <div className="cmd-composer">
            {renderComposerFields(
              {
                description: newTaskDescription,
                deadline: newTaskDeadline,
                estimate: newTaskEstimate,
                priority: newTaskPriority,
              },
              {
                description: setNewTaskDescription,
                deadline: setNewTaskDeadline,
                estimate: setNewTaskEstimate,
                priority: setNewTaskPriority,
              }
            )}
            {composerHint && (
              <p className="cmd-composer-hint" role="alert">
                {composerHint}
              </p>
            )}
            <div className="cmd-composer-bar">
              <button
                type="button"
                className="cmd-task-act is-always"
                onClick={() => {
                  setShowAddTask(false);
                  setShowAddDetails(false);
                  setNewTaskTitle("");
                  setNewTaskDescription("");
                  setNewTaskDeadline("");
                  setNewTaskEstimate("");
                  setComposerHint(null);
                }}
                aria-label="Cancel"
              >
                <X />
              </button>
              <button
                type="button"
                className="cmd-composer-add"
                onClick={attemptCreateTask}
                disabled={addingTask}
                aria-disabled={!newTaskTitle.trim()}
              >
                {addingTask && <Loader2 className="h-3 w-3 animate-spin" />}
                Add task
              </button>
            </div>
          </div>
        )}

        <hr className="cmd-rail-seam" />

        {/* ══ PROJECTS ══ */}
        <div className="cmd-rail-head">
          <span className="cmd-rail-label">Projects</span>
          <div className="cmd-rail-tools">
            <span className="cmd-rail-meta">{activeProjects.length} active</span>
            <CreateProjectDialog
              triggerLabel="New"
              triggerVariant="ghost"
              triggerSize="sm"
              triggerClassName="h-[26px] rounded-lg border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.02)] px-2.5 text-[11px] font-normal text-[var(--t3)] hover:bg-[rgba(var(--wb-neutral-rgb),0.05)] hover:text-[var(--t1)]"
            />
          </div>
        </div>

        {activeProjects.length === 0 && !loading ? (
          <p className="cmd-rail-empty">No active projects.</p>
        ) : (
          activeProjects.map((project) => {
            const health = HEALTH_CONFIG[project.health] ?? HEALTH_CONFIG.on_track;
            const countdown = getCountdown(project.deadline);
            const done = Math.max(0, project.done_tasks);
            const total = Math.max(0, project.total_tasks);
            const percent = total > 0 ? Math.round((done / total) * 100) : 0;

            return (
              <button
                key={project.id}
                type="button"
                className="cmd-proj"
                style={{ "--cmd-hc": health.color } as React.CSSProperties}
                onClick={() => {
                  window.location.href = `/projects/${project.id}`;
                }}
              >
                <div className="cmd-proj-top">
                  <span className="cmd-proj-status">
                    <span className="hd" />
                    {health.label}
                  </span>
                  <span className="cmd-proj-due">
                    {project.deadline
                      ? `Due ${formatDateLabel(project.deadline, { month: "short", day: "numeric" })}`
                      : "No deadline"}
                  </span>
                </div>

                <div className="cmd-proj-row">
                  <span className="cmd-proj-name">{project.name}</span>
                  {countdown && <span className="cmd-proj-cd">{countdown.label}</span>}
                </div>

                <div className="cmd-proj-bar">
                  <i style={{ width: `${percent}%` }} />
                </div>

                <div className="cmd-proj-sub">
                  {total > 0
                    ? `${done} of ${total} task${total !== 1 ? "s" : ""} complete`
                    : "No tasks yet"}
                </div>
              </button>
            );
          })
        )}
      </div>

      {editingTask && (
        <EditTaskDialog
          task={editingTask}
          open={!!editingTask}
          onOpenChange={(open) => {
            if (!open) setEditingTask(null);
          }}
          onSaved={fetchData}
          allTasks={flatTasks}
        />
      )}
    </aside>
  );
}

function formatDue(deadline: string): string {
  const d = new Date(deadline);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const deadlineDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((deadlineDay.getTime() - todayStart.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "today";
  if (diffDays > 0) return `+${diffDays}d`;
  return `${diffDays}d`;
}
