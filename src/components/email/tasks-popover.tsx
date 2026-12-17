"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, CheckCircle2, ChevronRight, ChevronDown, RotateCcw, Loader2, Paperclip } from "lucide-react";
import { getCompletedTasks, getPriorityDisplay } from "@/lib/task-priority";
import { formatCompletedLabel, formatDueLabel } from "@/lib/date-utils";
import { cn } from "@/lib/utils";
import type { Task } from "@/lib/types";
import { usePopoverRoom } from "./use-popover-room";

// Rows carry the full `Task` (src/lib/types.ts) rather than a narrowed shape:
// the priority pill reads `effective_priority`/`priority_escalated`, and
// clicking a row hands the whole task to EditTaskDialog.
// Note: `Task` has no boolean `done` field — completion is
// `status === "done"` (see src/app/api/tasks/route.ts / task-panel.tsx).

export interface TasksPopoverProps {
  open: boolean;
  messageId: string | null;
  createState: "idle" | "pending" | "done" | string; // taskCreationState[messageId]
  /** Kept after the brief success indicator, so the task can be opened here. */
  createdTask?: Task;
  onCreateFromEmail: () => void; // wire to () => handleCreateTaskFromMessage(selectedMessage)
  /**
   * Open the task editor for a row. The parent owns the dialog and closes this
   * popover: `.email-pop` sits at z-index 60 behind a full-screen click-catcher
   * at 59, while the shadcn Dialog portals to <body> at z-50 — and neither
   * `.mail-read` nor `.read-toolbar` opens a stacking context, so mounting the
   * dialog from in here would paint the popover on top of the modal.
   * `allTasks` feeds the dialog's "Blocked by" picker.
   */
  onEditTask: (task: Task, allTasks: Task[]) => void;
  onClose: () => void;
}

// GET/POST /api/tasks return decorated `Task` objects. Validate the two fields
// every row renders; the rest is the route's contract (decorateTaskPriority),
// and getPriorityDisplay defends the pill against anything off the 1-4 scale.
function isTask(value: unknown): value is Task {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.title === "string";
}

// Every non-2xx response from /api/tasks (400/401/404/500/503) returns
// `{ error: string }` (requireAuth, and every catch block in route.ts).
// Surface that real message instead of a bare status code when we have it.
function extractErrorMessage(body: unknown, fallback: string): string {
  if (
    body &&
    typeof body === "object" &&
    "error" in body &&
    typeof (body as { error: unknown }).error === "string"
  ) {
    return (body as { error: string }).error;
  }
  return fallback;
}

export function TasksPopover(props: TasksPopoverProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [addingTask, setAddingTask] = useState(false);
  const [addResult, setAddResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [taskSearch, setTaskSearch] = useState("");
  const [attachingTaskId, setAttachingTaskId] = useState<string | null>(null);
  const [attached, setAttached] = useState<ReadonlySet<string>>(new Set());
  const [attachResult, setAttachResult] = useState<{ messageId: string; task: Task; error?: string } | null>(null);
  // Completed tasks are hidden by default (this is the active-work view); the
  // toggle reveals them so a task checked off — including by accident — can be
  // found and reopened without leaving the popover.
  const [showCompleted, setShowCompleted] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  usePopoverRoom(popRef, props.open);

  // Focus management + Escape-to-close, consistent with FolderMenu (Task 4): move
  // focus into the popover when it opens (the task search is the natural
  // first stop for keyboard users), and close on Escape from anywhere inside it.
  useEffect(() => {
    if (!props.open) return;
    // The task editor may have detached a link since the last visit. Durable
    // duplicates are handled by the API; this only locks this open session.
    setAttached(new Set());
    setAttachResult(null);
    const container = popRef.current;
    if (!container) return;
    const firstFocusable = container.querySelector<HTMLElement>("input, button");
    (firstFocusable ?? container).focus();
  }, [props.open]);

  // GET /api/tasks returns the task array directly — decorateTasksForDisplay
  // returns `Task[]`, not `{ tasks: [...] }`.
  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // Flat includes project subtasks, so an email can join the actual work
      // item rather than being limited to its parent phase.
      const res = await fetch("/api/tasks?flat=true");
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(extractErrorMessage(body, `Tasks failed (${res.status})`));
      }
      if (!Array.isArray(body)) {
        throw new Error("Tasks response had an unexpected shape");
      }
      setTasks(body as Task[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load tasks");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!props.open) return;
    void loadTasks();
  }, [props.open, props.createdTask?.id, loadTasks]);

  async function attachEmail(task: Task) {
    const messageId = props.messageId;
    if (!messageId || attachingTaskId) return;
    setAttachingTaskId(task.id);
    setAttachResult(null);
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(task.id)}/emails`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId }),
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        throw new Error(extractErrorMessage(body, "Couldn't attach this email. Try again."));
      }
      setAttached((previous) => new Set([...previous, `${messageId}:${task.id}`]));
      setAttachResult({ messageId, task });
    } catch (error) {
      setAttachResult({ messageId, task, error: error instanceof Error ? error.message : "Couldn't attach this email. Try again." });
    } finally {
      setAttachingTaskId(null);
    }
  }

  // POST /api/tasks returns the created task directly — decorateTaskPriority
  // returns a `Task`, not `{ task: {...} }` — with status 201 on success.
  async function addTask() {
    const title = newTitle.trim();
    if (!title) {
      setAddResult(null);
      setError("Enter a title for the independent task.");
      titleInputRef.current?.focus();
      return;
    }
    if (addingTask) return;

    setAddingTask(true);
    setAddResult(null);
    setError(null);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(extractErrorMessage(body, `Add failed (${res.status})`));
      }
      if (!isTask(body)) {
        throw new Error("Add task response had an unexpected shape");
      }
      setTasks((prev) => [...prev, body]);
      setNewTitle("");
      setAddResult("Independent task added.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add task");
    } finally {
      setAddingTask(false);
    }
  }

  // Tasks are shared state with Command's rail, so completing one here must write
  // through the same way that rail does (task-panel.tsx: PATCH the status, refetch).
  async function toggleTask(id: string, done: boolean) {
    setError(null);
    try {
      const res = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: done ? "done" : "pending" }),
      });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        throw new Error(extractErrorMessage(body, `Update failed (${res.status})`));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update task");
    } finally {
      await loadTasks();
    }
  }

  if (!props.open) return null;
  const creating = props.createState === "pending";
  const created = props.createState === "done";
  const creationError = !["idle", "pending", "done"].includes(props.createState) ? props.createState : null;
  // Show active work, exactly as Command's rail does by default
  // (task-panel.tsx: `tasks.filter((t) => t.status !== "done")`). Rendering the raw
  // list buries the few live tasks under every task ever completed.
  const search = taskSearch.trim().toLocaleLowerCase();
  const visibleTasks = tasks.filter((task) => !search || `${task.title} ${task.project ?? ""}`.toLocaleLowerCase().includes(search));
  const activeTasks = visibleTasks.filter((t) => t.status !== "done");
  // Completed tasks, most-recently-finished first, for the "show completed" view.
  const completedTasks = getCompletedTasks(visibleTasks);
  const visibleAttachResult = attachResult?.messageId === props.messageId ? attachResult : null;

  // Active and completed rows share this markup; `done` flips the leading button
  // from "complete" to "reopen" and drops the priority pill (moot once done).
  const renderTaskRow = (t: Task, done: boolean) => {
    const priority = getPriorityDisplay(t);
    const dueLabel = formatDueLabel(t.deadline);
    // formatDueLabel is the single source of truth for the date maths — a past
    // deadline is the only case that renders a negative offset.
    const isOverdue = dueLabel.startsWith("-");
    const isWaiting = t.status === "waiting";
    const subtaskCount = t.subtasks?.length ?? 0;
    const alreadyAttached = (t.source === "email" && t.source_ref === props.messageId)
      || attached.has(`${props.messageId}:${t.id}`);

    // At-a-glance signals, mirroring the workbench task rail (right-panel.tsx)
    // so the same task reads the same on both surfaces.
    const meta: ReactNode[] = [];
    if (t.source === "email") {
      meta.push(<span key="source" className="email-source">Email</span>);
    }
    if (done) {
      const completedLabel = formatCompletedLabel(t.completed_at ?? t.updated_at);
      if (completedLabel) meta.push(<span key="completed">Completed {completedLabel}</span>);
    } else {
      if (isWaiting) meta.push(<span key="waiting">Waiting</span>);
      if (isOverdue && !isWaiting) meta.push(<span key="overdue" className="od">Overdue</span>);
      if (t.project_id && t.project) meta.push(<span key="project">{t.project}</span>);
      if (dueLabel) meta.push(<span key="due" className={cn(isOverdue && "od")}>{dueLabel}</span>);
      if (t.estimated_minutes) meta.push(<span key="minutes">{t.estimated_minutes}m</span>);
      if (subtaskCount > 0) {
        meta.push(
          <span key="subtasks">
            {subtaskCount} subtask{subtaskCount !== 1 ? "s" : ""}
          </span>
        );
      }
      // Explains a pill that disagrees with the task's stored priority — without
      // this, a Low task rendering "Urgent" just looks wrong.
      if (t.priority_escalated) meta.push(<span key="auto">Auto {priority.label}</span>);
    }

    return (
      <div key={t.id} className={cn("tasks-pop-row", done && "is-done")}>
        <button
          type="button"
          className={cn("tasks-pop-check", done && "is-done")}
          title={done ? "Reopen task" : "Mark done"}
          aria-label={done ? `Reopen "${t.title}"` : `Mark "${t.title}" done`}
          onClick={() => void toggleTask(t.id, !done)}
        >
          {done ? <RotateCcw size={14} /> : <CheckCircle2 size={14} />}
        </button>
        <div className="tasks-pop-body">
          <div className="tasks-pop-line">
            <button
              type="button"
              className="tasks-pop-title"
              title={t.description ? `${t.title}\n\n${t.description}` : t.title}
              onClick={() => props.onEditTask(t, tasks)}
            >
              {t.title}
            </button>
            {!done && (
              <span
                className={cn("cmd-pri", "is-static", `p${priority.level}`)}
                title={
                  t.priority_escalated
                    ? `${priority.label} — auto-escalated by its deadline`
                    : `${priority.label} priority`
                }
              >
                {priority.label}
              </span>
            )}
          </div>
          {meta.length > 0 && <div className="tasks-pop-meta">{meta}</div>}
          {props.messageId && (
            <button
              type="button"
              className="act-btn tasks-pop-attach"
              aria-label={alreadyAttached ? `Email already attached to ${t.title}` : `Attach selected email to ${t.title}`}
              disabled={alreadyAttached || attachingTaskId !== null}
              onClick={() => void attachEmail(t)}
            >
              {attachingTaskId === t.id ? <Loader2 className="animate-spin" size={13} /> : <Paperclip size={13} />}
              {alreadyAttached ? "Email attached" : attachingTaskId === t.id ? "Attaching…" : "Attach selected email"}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={props.onClose} aria-hidden />
      <div
        className="email-pop tasks-pop"
        role="dialog"
        aria-label="Tasks"
        ref={popRef}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") props.onClose();
        }}
      >
        <div className="email-pop-head"><span>Tasks</span></div>
        <input className="tasks-pop-add" aria-label="Find a task" placeholder="Find a task or project" value={taskSearch} onChange={(event) => setTaskSearch(event.target.value)} />
        <p className="tasks-pop-create-help">Attach this email to an existing task, or open a task to view its emails.</p>
        {error && <div style={{ color: "var(--wb-accent)", fontSize: 11, marginBottom: 8 }}>{error}</div>}
        {visibleAttachResult && (
          <div className="tasks-pop-result" role={visibleAttachResult.error ? "alert" : "status"} style={visibleAttachResult.error ? { color: "var(--wb-accent)" } : undefined}>
            {visibleAttachResult.error ? visibleAttachResult.error : <>Email attached to “{visibleAttachResult.task.title}”.{" "}
              <button type="button" className="act-btn" onClick={() => props.onEditTask(visibleAttachResult.task, tasks)}>Open task</button>
            </>}
          </div>
        )}

        {/* Only the rows scroll. The composer below is a sibling of this, so a
            long list can never push it off the bottom of the screen again. */}
        <div className="tasks-pop-list">
          {loading ? (
            <div className="tasks-pop-row"><Loader2 className="animate-spin" size={14} /> Loading…</div>
          ) : activeTasks.length === 0 ? (
            <div className="tasks-pop-row" style={{ color: "var(--t4)" }}>{search ? "No matching active tasks" : "No active tasks"}</div>
          ) : (
            activeTasks.map((t) => renderTaskRow(t, false))
          )}

          {completedTasks.length > 0 && (
            <>
              <button
                type="button"
                className="tasks-pop-toggle"
                aria-expanded={showCompleted}
                onClick={() => setShowCompleted((prev) => !prev)}
              >
                {showCompleted ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {showCompleted ? "Hide completed" : `Show completed (${completedTasks.length})`}
              </button>
              {showCompleted && (
                // Keeps its own cap so a long completed history can't swallow the
                // whole scroll region and bury the active tasks above it.
                <div className="tasks-pop-done-list">
                  {completedTasks.map((t) => renderTaskRow(t, true))}
                </div>
              )}
            </>
          )}
        </div>

        <div className="tasks-pop-create" aria-label="Create an independent task">
          <div className="tasks-pop-create-label">New independent task</div>
          <div className="tasks-pop-create-help">
            Creates a standalone task, not a copy of this email.
          </div>
          <form
            className="tasks-pop-add-row"
            onSubmit={(event) => {
              event.preventDefault();
              void addTask();
            }}
          >
            <input
              ref={titleInputRef}
              className="tasks-pop-add"
              aria-label="Independent task title"
              placeholder="Type a task title"
              value={newTitle}
              onChange={(event) => {
                setNewTitle(event.target.value);
                setAddResult(null);
                if (error) setError(null);
              }}
              disabled={addingTask}
            />
            <button className="act-btn ai" type="submit" disabled={addingTask}>
              {addingTask ? <Loader2 className="animate-spin" size={13} /> : <Plus size={13} />}
              {addingTask ? "Adding…" : "Add task"}
            </button>
          </form>
          {addResult && <div className="tasks-pop-result" role="status">{addResult}</div>}
        </div>

        <div className="tasks-pop-or" aria-hidden="true"><span>or</span></div>
        <div className="tasks-pop-create-help">
          Keeps the full email and its attachments available on the task.
        </div>
        {creationError && <div role="alert" style={{ color: "var(--wb-accent)", fontSize: 11 }}>{creationError}</div>}
        <button
          className="act-btn"
          style={{ width: "100%", justifyContent: "center" }}
          disabled={!props.messageId || creating}
          onClick={props.onCreateFromEmail}
        >
          {creating ? <Loader2 className="animate-spin" size={13} /> : <Plus size={13} />}
          {created ? "Task created from email" : "Create task from selected email"}
        </button>
        {props.createdTask && (
          <div className="tasks-pop-result" role="status">
            Email linked.{" "}
            <button type="button" className="act-btn" onClick={() => props.onEditTask(props.createdTask!, tasks)}>
              Open created task
            </button>
          </div>
        )}
      </div>
    </>
  );
}
