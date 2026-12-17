"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CheckSquare,
  Plus,
  Circle,
  CheckCircle2,
  Clock,
  Trash2,
  AlertCircle,
  ChevronUp,
  ChevronDown,
  Hourglass,
  Lock,
  ChevronRight,
  Pencil,
} from "lucide-react";
import { PRIORITY_LABELS, type Task, type CreateTaskInput } from "@/lib/types";
import { EditTaskDialog } from "@/components/edit-task-dialog";

function isOverdue(task: Task): boolean {
  if (!task.deadline || task.status === "done") return false;
  const deadline = new Date(task.deadline + "T23:59:59");
  return deadline < new Date();
}

function isDueSoon(task: Task): boolean {
  if (!task.deadline || task.status === "done") return false;
  const deadline = new Date(task.deadline + "T23:59:59");
  const now = new Date();
  const diff = deadline.getTime() - now.getTime();
  return diff > 0 && diff < 2 * 24 * 60 * 60 * 1000; // within 2 days
}

function getDayCount(deadline: string): string {
  const d = new Date(deadline);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const deadlineDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = Math.round((deadlineDay.getTime() - todayStart.getTime()) / (1000 * 60 * 60 * 24));
  if (diff === 0) return "today";
  if (diff > 0) return `+${diff}d`;
  return `${diff}d`;
}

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

const TASK_STATUS_CONFIG: Record<Task["status"], { label: string; color: string }> = {
  pending: {
    label: "Pending",
    color: "bg-muted text-muted-foreground border-border",
  },
  scheduled: {
    label: "Scheduled",
    color: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  in_progress: {
    label: "In Progress",
    color: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  waiting: {
    label: "Waiting",
    color: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  },
  done: {
    label: "Done",
    color: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
};

async function getResponseError(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await response.json()) as { error?: string };
    return data.error ?? fallback;
  } catch {
    return fallback;
  }
}

// ─── Inline subtask adder ───────────────────────────────────
function InlineSubtaskAdder({
  parentId,
  onCreated,
}: {
  parentId: string;
  onCreated: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim(), parent_id: parentId, priority: 3 }),
      });
      if (res.ok) {
        setTitle("");
        setAdding(false);
        onCreated();
      }
    } finally {
      setSaving(false);
    }
  }

  if (!adding) {
    return (
      <button
        onClick={() => setAdding(true)}
        className="ml-8 flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
      >
        <Plus className="h-2.5 w-2.5" /> Add subtask
      </button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="ml-8 flex gap-1.5 py-1">
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Subtask title..."
        className="h-7 rounded-lg text-xs"
        autoFocus
        onKeyDown={(e) => { if (e.key === "Escape") setAdding(false); }}
      />
      <Button type="submit" size="icon" className="h-7 w-7 shrink-0 rounded-lg" disabled={!title.trim() || saving}>
        <Plus className="h-3 w-3" />
      </Button>
    </form>
  );
}

// ─── Single task item ────────────────────────────────────────
function TaskItem({
  task,
  onToggle,
  onDelete,
  onMove,
  onEdit,
  onSetPriority,
  onSetStatus,
  isSubtask = false,
  totalSiblings = 1,
  index = 0,
}: {
  task: Task;
  onToggle: (id: string, done: boolean) => void;
  onDelete: (id: string) => void;
  onMove: (id: string, direction: "up" | "down") => void;
  onEdit: (task: Task) => void;
  onSetPriority: (id: string, priority: 1 | 2 | 3 | 4) => void;
  onSetStatus: (id: string, status: Task["status"]) => void;
  isSubtask?: boolean;
  totalSiblings?: number;
  index?: number;
}) {
  const isDone = task.status === "done";
  const isWaiting = task.status === "waiting";
  const displayPriority = task.effective_priority ?? task.priority;
  const priority = PRIORITY_CONFIG[displayPriority];
  const status = TASK_STATUS_CONFIG[task.status];
  const overdue = isOverdue(task);
  const dueSoon = isDueSoon(task);
  const dayCount = task.deadline ? getDayCount(task.deadline) : null;

  const isBlocked = (task.blocked_by ?? []).some(
    (d) => d.depends_on_status !== "done"
  );

  return (
    <div
      className={`group relative flex items-start gap-3 rounded-2xl px-4 py-3 transition-all hover:bg-muted/40 ${
        isSubtask ? "ml-7 border-l-2 border-border/60 pl-5" : ""
      } ${isBlocked ? "opacity-50" : ""} ${
        overdue ? "bg-red-500/[0.04] hover:bg-red-500/[0.08]" : ""
      }`}
    >
      {/* Overdue accent bar */}
      {overdue && !isSubtask && (
        <div className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full bg-red-500" />
      )}

      {/* Toggle */}
      <button
        onClick={() => !isBlocked && onToggle(task.id, !isDone)}
        className={`mt-0.5 shrink-0 transition-all ${
          isBlocked
            ? "cursor-not-allowed text-muted-foreground/25"
            : isWaiting
              ? "text-violet-400"
              : isDone
                ? "text-primary"
                : "text-muted-foreground/50 hover:text-primary hover:scale-110"
        }`}
        disabled={isBlocked}
        title={isBlocked ? "Blocked by dependency" : isWaiting ? "Waiting for response" : undefined}
      >
        {isBlocked ? (
          <Lock className="h-[18px] w-[18px]" />
        ) : isWaiting ? (
          <Hourglass className="h-[18px] w-[18px]" />
        ) : isDone ? (
          <CheckCircle2 className="h-[18px] w-[18px]" />
        ) : (
          <Circle className="h-[18px] w-[18px]" />
        )}
      </button>

      {/* Content — click title to edit */}
      <div className="min-w-0 flex-1">
        <button
          onClick={() => onEdit(task)}
          className={`text-left text-[14px] font-medium leading-snug transition-colors hover:text-primary ${
            isDone ? "text-muted-foreground/60 line-through" : ""
          } ${overdue ? "text-red-400" : ""}`}
        >
          {task.title}
        </button>
        {task.description && (
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground/80 line-clamp-2">
            {task.description}
          </p>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger
              className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold tracking-wide outline-none transition-colors hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring ${status.color}`}
              title="Change status"
            >
              {status.label}
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-40 rounded-xl border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,18,0.92)] text-[rgba(255,255,255,0.84)] backdrop-blur-xl"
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
          <DropdownMenu>
            <DropdownMenuTrigger
              className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold tracking-wide outline-none transition-colors hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring ${priority.color}`}
              title="Change priority"
            >
              {priority.label}
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-40 rounded-xl border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,18,0.92)] text-[rgba(255,255,255,0.84)] backdrop-blur-xl"
            >
              <DropdownMenuGroup>
                <DropdownMenuLabel>Priority</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={String(task.priority)}
                  onValueChange={(value) => onSetPriority(task.id, Number(value) as 1 | 2 | 3 | 4)}
                >
                  {[1, 2, 3, 4].map((level) => (
                    <DropdownMenuRadioItem
                      key={level}
                      value={String(level)}
                      className="rounded-md"
                    >
                      {PRIORITY_LABELS[level]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {task.estimated_minutes && (
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground/70">
              <Clock className="h-3 w-3" />
              {task.estimated_minutes}m
            </span>
          )}
          {dayCount && (
            <span className={`text-[11px] font-semibold tabular-nums ${
              overdue ? "text-red-400" : dueSoon ? "text-amber-400" : "text-muted-foreground/70"
            }`}>
              {dayCount}
            </span>
          )}
          {task.priority_escalated && (
            <Badge
              variant="outline"
              className="rounded-lg border-sky-500/30 px-2 py-0.5 text-[10px] text-sky-300"
            >
              Auto {priority.label}
            </Badge>
          )}
          {task.project && (
            <span className="rounded-md bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground/60">{task.project}</span>
          )}
          {isBlocked && (
            <Badge variant="outline" className="rounded-lg border-yellow-500/30 px-2 py-0.5 text-[10px] text-yellow-400">
              <Lock className="mr-1 h-2.5 w-2.5" />
              Blocked
            </Badge>
          )}
          {(task.subtasks ?? []).length > 0 && (
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground/60">
              <ChevronRight className="h-3 w-3" />
              {task.subtasks!.filter((s) => s.status === "done").length}/{task.subtasks!.length}
            </span>
          )}
        </div>
        {/* Show what's blocking this task */}
        {isBlocked && (
          <div className="mt-1.5 text-[11px] text-yellow-400/70">
            Waiting on: {(task.blocked_by ?? [])
              .filter((d) => d.depends_on_status !== "done")
              .map((d) => d.depends_on_title)
              .join(", ")}
          </div>
        )}
      </div>

      {/* Edit + reorder + delete — larger touch targets */}
      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        <button onClick={() => onEdit(task)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="Edit">
          <Pencil className="h-3.5 w-3.5" />
        </button>
        {index > 0 && (
          <button onClick={() => onMove(task.id, "up")} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="Move up">
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
        )}
        {index < totalSiblings - 1 && (
          <button onClick={() => onMove(task.id, "down")} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="Move down">
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        )}
        <button onClick={() => onDelete(task.id)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-red-500/10 hover:text-red-400" title="Delete">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

// ─── Create task dialog ──────────────────────────────────────
function CreateTaskDialog({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("3");
  const [estimatedMinutes, setEstimatedMinutes] = useState("");
  const [deadline, setDeadline] = useState("");
  const [project, setProject] = useState("");
  const selectedPriorityLabel =
    PRIORITY_LABELS[Number(priority) as 1 | 2 | 3 | 4] ?? PRIORITY_LABELS[4];

  function reset() {
    setTitle(""); setDescription(""); setPriority("3");
    setEstimatedMinutes(""); setDeadline(""); setProject("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const body: CreateTaskInput = {
        title: title.trim(),
        description: description.trim() || undefined,
        priority: Number(priority) as 1 | 2 | 3 | 4,
        estimated_minutes: estimatedMinutes ? Number(estimatedMinutes) : undefined,
        deadline: deadline || undefined,
        project: project.trim() || undefined,
      };
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      reset(); setOpen(false); onCreated();
    } catch (err) { console.error("Create task error:", err); }
    finally { setSaving(false); }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="ghost" size="icon" className="h-7 w-7 rounded-lg">
            <Plus className="h-4 w-4" />
          </Button>
        }
      />
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Task</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="title">Title</Label>
            <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)}
              placeholder="What needs to be done?" className="rounded-xl" autoFocus />
          </div>
          <div className="space-y-2">
            <Label htmlFor="description">Description</Label>
            <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional details..." className="min-h-[60px] rounded-xl" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Priority</Label>
              <Select value={priority} onValueChange={(val) => { if (val !== null) setPriority(val); }}>
                <SelectTrigger className="rounded-xl"><SelectValue>{selectedPriorityLabel}</SelectValue></SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="1">{PRIORITY_LABELS[1]}</SelectItem>
                  <SelectItem value="2">{PRIORITY_LABELS[2]}</SelectItem>
                  <SelectItem value="3">{PRIORITY_LABELS[3]}</SelectItem>
                  <SelectItem value="4">{PRIORITY_LABELS[4]}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="estimated">Duration (min)</Label>
              <Input id="estimated" type="number" min="5" step="5" value={estimatedMinutes}
                onChange={(e) => setEstimatedMinutes(e.target.value)} placeholder="30" className="rounded-xl" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="deadline">Deadline</Label>
              <Input id="deadline" type="date" value={deadline}
                onChange={(e) => setDeadline(e.target.value)} className="rounded-xl" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="project">Project</Label>
              <Input id="project" value={project} onChange={(e) => setProject(e.target.value)}
                placeholder="Optional" className="rounded-xl" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <DialogClose
              render={
                <Button type="button" variant="ghost" className="rounded-xl">
                  Cancel
                </Button>
              }
            />
            <Button type="submit" disabled={!title.trim() || saving} className="rounded-xl">
              {saving ? "Creating..." : "Create Task"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Main panel ──────────────────────────────────────────────
export function TaskPanel() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  const fetchTasks = useCallback(async () => {
    try {
      const res = await fetch("/api/tasks");
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "Failed to fetch tasks");
      }
      setTasks(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tasks");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchTasks(); }, [fetchTasks]);

  async function toggleTask(id: string, done: boolean) {
    try {
      setError(null);
      const res = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: done ? "done" : "pending" }),
      });
      if (!res.ok) {
        throw new Error(await getResponseError(res, "Failed to update task"));
      }
      fetchTasks();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update task"
      );
      fetchTasks();
    }
  }

  async function deleteTask(id: string) {
    try {
      setError(null);
      const res = await fetch(`/api/tasks/${id}`, { method: "DELETE" });
      if (!res.ok) {
        throw new Error(await getResponseError(res, "Failed to delete task"));
      }
      fetchTasks();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete task"
      );
      fetchTasks();
    }
  }

  async function moveTask(id: string, direction: "up" | "down") {
    // Find the task and its siblings
    const taskIndex = tasks.findIndex((t) => t.id === id);
    if (taskIndex === -1) {
      // Check subtasks
      for (const parent of tasks) {
        const subtasks = parent.subtasks ?? [];
        const subIndex = subtasks.findIndex((s) => s.id === id);
        if (subIndex !== -1) {
          const swapIndex = direction === "up" ? subIndex - 1 : subIndex + 1;
          if (swapIndex < 0 || swapIndex >= subtasks.length) return;
          try {
            setError(null);
            const [firstRes, secondRes] = await Promise.all([
              fetch(`/api/tasks/${subtasks[subIndex].id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sort_order: subtasks[swapIndex].sort_order }),
              }),
              fetch(`/api/tasks/${subtasks[swapIndex].id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sort_order: subtasks[subIndex].sort_order }),
              }),
            ]);
            if (!firstRes.ok || !secondRes.ok) {
              throw new Error("Failed to reorder tasks");
            }
            fetchTasks();
          } catch (err) {
            setError(
              err instanceof Error ? err.message : "Failed to reorder tasks"
            );
            fetchTasks();
          }
          return;
        }
      }
      return;
    }

    const swapIndex = direction === "up" ? taskIndex - 1 : taskIndex + 1;
    if (swapIndex < 0 || swapIndex >= tasks.length) return;

    // Swap sort_order
    try {
      setError(null);
      const [firstRes, secondRes] = await Promise.all([
        fetch(`/api/tasks/${tasks[taskIndex].id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sort_order: tasks[swapIndex].sort_order }),
        }),
        fetch(`/api/tasks/${tasks[swapIndex].id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sort_order: tasks[taskIndex].sort_order }),
        }),
      ]);
      if (!firstRes.ok || !secondRes.ok) {
        throw new Error("Failed to reorder tasks");
      }
      fetchTasks();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to reorder tasks"
      );
      fetchTasks();
    }
  }

  async function setTaskPriority(id: string, priority: 1 | 2 | 3 | 4) {
    try {
      setError(null);
      const res = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ priority }),
      });
      if (!res.ok) {
        throw new Error(await getResponseError(res, "Failed to update priority"));
      }
      fetchTasks();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update priority"
      );
      fetchTasks();
    }
  }

  async function setTaskStatus(id: string, status: Task["status"]) {
    try {
      setError(null);
      const res = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        throw new Error(await getResponseError(res, "Failed to update status"));
      }
      fetchTasks();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update status"
      );
      fetchTasks();
    }
  }

  const activeTasks = tasks.filter((t) => t.status !== "done");
  const doneTasks = tasks.filter((t) => t.status === "done");
  const overdueTasks = activeTasks.filter(isOverdue);
  const currentTasks = activeTasks.filter((t) => !isOverdue(t));
  const displayActive = showDone ? tasks : activeTasks;

  // Count all active including subtasks
  const totalActive = activeTasks.reduce(
    (sum, t) => sum + 1 + (t.subtasks?.filter((s) => s.status !== "done").length ?? 0),
    0
  );

  function renderTaskGroup(taskList: Task[], startIndex: number) {
    return taskList.map((task, i) => (
      <div key={task.id}>
        <TaskItem
          task={task}
          onToggle={toggleTask}
          onDelete={deleteTask}
          onMove={moveTask}
          onEdit={setEditingTask}
          onSetPriority={setTaskPriority}
          onSetStatus={setTaskStatus}
          index={startIndex + i}
          totalSiblings={displayActive.length}
        />
        {/* Subtasks */}
        {(task.subtasks ?? []).length > 0 && (
          <div>
            {(showDone ? task.subtasks! : task.subtasks!.filter((s) => s.status !== "done")).map((sub, si, arr) => (
              <TaskItem
                key={sub.id}
                task={sub}
                onToggle={toggleTask}
                onDelete={deleteTask}
                onMove={moveTask}
                onEdit={setEditingTask}
                onSetPriority={setTaskPriority}
                onSetStatus={setTaskStatus}
                isSubtask
                index={si}
                totalSiblings={arr.length}
              />
            ))}
          </div>
        )}
        {/* Add subtask button */}
        {task.status !== "done" && (
          <InlineSubtaskAdder parentId={task.id} onCreated={fetchTasks} />
        )}
      </div>
    ));
  }

  return (
    <Card className="overflow-hidden rounded-[28px] border-border bg-card shadow-xl">
      <CardHeader className="border-b border-border pb-4">
        <CardTitle className="flex flex-wrap items-center gap-3 text-base">
          <CheckSquare className="h-4 w-4 text-primary" />
          <span className="font-semibold">Tasks</span>
          <Badge
            variant="outline"
            className="rounded-full border-border bg-muted px-3 py-1 text-[10px] uppercase tracking-[0.18em] text-muted-foreground"
          >
            {totalActive}
          </Badge>
          {overdueTasks.length > 0 && (
            <Badge
              variant="outline"
              className="rounded-full border-red-500/30 bg-red-500/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-red-400"
            >
              {overdueTasks.length} overdue
            </Badge>
          )}
          <div className="ml-auto">
            <CreateTaskDialog onCreated={fetchTasks} />
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-4">
        {loading ? (
          <div className="space-y-3 py-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-14 animate-pulse rounded-2xl bg-muted/40" />
            ))}
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />{error}
          </div>
        ) : displayActive.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <div className="mb-3 rounded-2xl bg-muted/30 p-4">
              <CheckSquare className="h-8 w-8 text-muted-foreground/30" />
            </div>
            <p className="text-sm text-muted-foreground">Nothing on your plate</p>
            <p className="mt-1 text-xs text-muted-foreground/60">Hit + to add a task</p>
          </div>
        ) : (
          <div>
            {/* Overdue section */}
            {overdueTasks.length > 0 && !showDone && (
              <>
                <p className="mb-1 mt-1 px-4 text-[10px] font-[800] uppercase tracking-[0.16em] text-red-400">
                  Overdue
                </p>
                {renderTaskGroup(overdueTasks, 0)}
                {currentTasks.length > 0 && (
                  <div className="my-3 border-t border-border/50" />
                )}
              </>
            )}

            {/* Current tasks */}
            {!showDone && currentTasks.length > 0 && overdueTasks.length > 0 && (
              <p className="mb-1 px-4 text-[10px] font-[800] uppercase tracking-[0.16em] text-muted-foreground">
                Current
              </p>
            )}
            {renderTaskGroup(showDone ? displayActive : currentTasks, overdueTasks.length)}
          </div>
        )}

        {doneTasks.length > 0 && (
          <button
            onClick={() => setShowDone(!showDone)}
            className="mt-3 w-full rounded-xl px-4 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
          >
            {showDone ? "Hide" : "Show"} {doneTasks.length} completed
          </button>
        )}

        {/* Edit dialog */}
        {editingTask && (
          <EditTaskDialog
            task={editingTask}
            open={!!editingTask}
            onOpenChange={(open) => { if (!open) setEditingTask(null); }}
            onSaved={fetchTasks}
            allTasks={tasks.flatMap((t) => [t, ...(t.subtasks ?? [])])}
          />
        )}
      </CardContent>
    </Card>
  );
}
