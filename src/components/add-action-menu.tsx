"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Plus, ListPlus, GitBranch } from "lucide-react";
import type { Task } from "@/lib/types";
import { addDependency } from "@/lib/task-actions";
import { cn } from "@/lib/utils";

export function AddActionMenu({
  parentId,
  projectId,
  projectLabel,
  currentTaskId,
  availableTasks,
  onCreated,
  variant = "default",
}: {
  parentId: string;
  projectId?: string | null;
  projectLabel?: string | null;
  currentTaskId?: string;
  availableTasks: Task[];
  onCreated: () => void;
  variant?: "default" | "bubble";
}) {
  const [mode, setMode] = useState<"idle" | "subtask" | "dependency">("idle");
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [saving, setSaving] = useState(false);
  const [depError, setDepError] = useState<string | null>(null);

  function resetSubtaskForm() {
    setTitle("");
    setDeadline("");
  }

  async function handleAddSubtask(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          parent_id: parentId,
          project_id: projectId ?? undefined,
          project: projectLabel ?? undefined,
          priority: 3,
          deadline: deadline || undefined,
        }),
      });
      if (res.ok) {
        resetSubtaskForm();
        setMode("idle");
        onCreated();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleAddDep(dependsOnId: string) {
    if (!currentTaskId) return;
    setDepError(null);
    const result = await addDependency(currentTaskId, dependsOnId);
    if (!result.ok) {
      setDepError(result.error ?? "Failed");
      return;
    }
    setMode("idle");
    onCreated();
  }

  /* ── Subtask inline form ──────────────────────────── */
  if (mode === "subtask") {
    // When in bubble variant (inside the 18px rail column), render as a floating
    // form so it doesn't get clipped by the narrow column.
    const formClass = variant === "bubble"
      ? "absolute left-0 top-0 z-10 flex min-w-[320px] flex-wrap gap-2 rounded-2xl border border-border bg-card p-2 shadow-lg"
      : "flex w-full min-w-[260px] flex-wrap gap-2";

    return (
      <div className={variant === "bubble" ? "relative" : undefined}>
        <form onSubmit={handleAddSubtask} className={formClass}>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Sub-task title..."
            className="h-8 min-w-0 flex-1 rounded-xl border-border bg-secondary text-xs"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                resetSubtaskForm();
                setMode("idle");
              }
            }}
          />
          <Input
            type="date"
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
            className="h-8 w-[148px] shrink-0 rounded-xl border-border bg-secondary text-xs"
          />
          <Button
            type="submit"
            size="icon"
            className="h-8 w-8 shrink-0 rounded-full"
            disabled={!title.trim() || saving}
          >
            <Plus className="h-3 w-3" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="h-8 shrink-0 rounded-full border border-border px-2 text-xs"
            onClick={() => {
              resetSubtaskForm();
              setMode("idle");
            }}
          >
            Cancel
          </Button>
        </form>
      </div>
    );
  }

  /* ── Dependency selector ──────────────────────────── */
  if (mode === "dependency") {
    const depContent = (
      <div className={cn(
        "space-y-2",
        variant === "bubble"
          ? "absolute left-0 top-0 z-10 min-w-[260px] rounded-2xl border border-border bg-card p-2 shadow-lg"
          : "w-full min-w-[200px]"
      )}>
        <Select
          onValueChange={(val: string | null) => {
            if (val) handleAddDep(val);
          }}
        >
          <SelectTrigger className="h-8 rounded-xl text-xs text-muted-foreground">
            <SelectValue placeholder="Select blocking task..." />
          </SelectTrigger>
          <SelectContent className="max-h-48 rounded-xl">
            {availableTasks.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {depError && <p className="text-[10px] text-destructive">{depError}</p>}
        <button
          type="button"
          onClick={() => setMode("idle")}
          className="text-[10px] text-muted-foreground hover:text-foreground"
        >
          Cancel
        </button>
      </div>
    );

    if (variant === "bubble") {
      return <div className="relative">{depContent}</div>;
    }
    return depContent;
  }

  /* ── Default: dropdown trigger ────────────────────── */

  // Show dropdown with both options when we have a task context (currentTaskId),
  // otherwise just show the subtask button
  const showDropdown = !!currentTaskId;
  const canAddDependency = availableTasks.length > 0;

  if (variant === "bubble" && currentTaskId) {
    return (
      <div className="relative flex flex-col gap-1">
        <button
          type="button"
          onClick={() => {
            resetSubtaskForm();
            setMode("subtask");
          }}
          className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-border bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          title="Add subtask"
        >
          <Plus className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => setMode("dependency")}
          disabled={!canAddDependency}
          className={cn(
            "flex h-[18px] w-[18px] items-center justify-center rounded-full border border-border bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
            !canAddDependency && "cursor-not-allowed opacity-40"
          )}
          title="Add dependency"
        >
          <GitBranch className="h-3 w-3" />
        </button>
      </div>
    );
  }

  if (!showDropdown) {
    // No task context — simple subtask button (section header, footer)
    if (variant === "bubble") {
      return (
        <button
          type="button"
          onClick={() => {
            resetSubtaskForm();
            setMode("subtask");
          }}
          className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-border bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className="h-3 w-3" />
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => {
          resetSubtaskForm();
          setMode("subtask");
        }}
        className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-3 py-1.5 text-[11px] text-foreground transition-colors hover:bg-accent"
      >
        <Plus className="h-3 w-3" />
        Add task
      </button>
    );
  }

  // Dropdown with both options — always shows dependency option when task context exists
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          variant === "bubble" ? (
            <button
              type="button"
              className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-border bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-3 w-3" />
            </button>
          ) : (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-3 py-1.5 text-[11px] text-foreground transition-colors hover:bg-accent"
            >
              <Plus className="h-3 w-3" />
              Add task
            </button>
          )
        }
      />
      <DropdownMenuContent align="start" className="rounded-xl">
        <DropdownMenuItem
          onClick={() => {
            resetSubtaskForm();
            setMode("subtask");
          }}
          className="text-xs"
        >
          <ListPlus className="mr-2 h-3.5 w-3.5" />
          Add sub-task
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => canAddDependency && setMode("dependency")}
          className={cn("text-xs", !canAddDependency && "opacity-40 cursor-not-allowed")}
          disabled={!canAddDependency}
        >
          <GitBranch className="mr-2 h-3.5 w-3.5" />
          {canAddDependency ? "Add dependency" : "Add dependency (need 2+ tasks)"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
