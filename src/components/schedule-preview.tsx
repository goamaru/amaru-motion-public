"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  CalendarPlus,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  Sparkles,
  AlertCircle,
} from "lucide-react";
import { PRIORITY_LABELS } from "@/lib/types";
import type { TimeblockResult } from "@/lib/timeblock";

const PRIORITY_DOT: Record<number, string> = {
  1: "bg-red-400",
  2: "bg-orange-400",
  3: "bg-amber-300",
  4: "bg-zinc-500",
};

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

type Phase = "idle" | "previewing" | "preview" | "committing" | "done" | "error";

export function ScheduleButton({ unscheduledCount }: { unscheduledCount: number }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [result, setResult] = useState<TimeblockResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handlePreview() {
    setPhase("previewing");
    setError(null);
    try {
      const res = await fetch("/api/timeblock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commit: false }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Failed to preview schedule");
      }
      const data: TimeblockResult = await res.json();
      setResult(data);
      setPhase("preview");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview failed");
      setPhase("error");
    }
  }

  async function handleCommit() {
    setPhase("committing");
    setError(null);
    try {
      const res = await fetch("/api/timeblock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commit: true }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Failed to schedule");
      }
      const data: TimeblockResult = await res.json();
      setResult(data);
      setPhase("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scheduling failed");
      setPhase("error");
    }
  }

  function handleReset() {
    setPhase("idle");
    setResult(null);
    setError(null);
  }

  // Idle: show the schedule button
  if (phase === "idle") {
    if (unscheduledCount === 0) return null;
    return (
      <Button
        onClick={handlePreview}
        variant="outline"
        className="gap-2 rounded-full border-primary/30 bg-primary/10 px-4 py-1.5 text-[11px] font-semibold text-primary hover:bg-primary/20"
      >
        <Sparkles className="h-3 w-3" />
        Schedule {unscheduledCount} task{unscheduledCount !== 1 ? "s" : ""}
      </Button>
    );
  }

  // Loading states
  if (phase === "previewing" || phase === "committing") {
    return (
      <div className="rounded-2xl border border-border bg-secondary p-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {phase === "previewing"
            ? "Finding open slots..."
            : "Creating calendar events..."}
        </div>
      </div>
    );
  }

  // Error
  if (phase === "error") {
    return (
      <div className="rounded-2xl border border-red-400/20 bg-red-400/[0.08] p-4">
        <div className="flex items-center gap-2 text-sm text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
        <Button
          onClick={handleReset}
          variant="ghost"
          size="sm"
          className="mt-2 rounded-lg text-xs"
        >
          Try again
        </Button>
      </div>
    );
  }

  if (!result) return null;

  // Done: show confirmation
  if (phase === "done") {
    return (
      <div className="rounded-2xl border border-green-400/20 bg-green-400/[0.08] p-4">
        <div className="mb-3 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-green-400" />
          <span className="text-sm font-medium text-green-300">
            {result.message}
          </span>
        </div>
        {result.scheduled.length > 0 && (
          <div className="space-y-1.5">
            {result.scheduled.map((item) => (
              <div key={item.taskId} className="flex items-center gap-2.5 text-[12px]">
                <span className="w-[110px] shrink-0 tabular-nums text-muted-foreground">
                  {formatTime(item.start)} – {formatTime(item.end)}
                </span>
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRIORITY_DOT[item.priority] ?? "bg-zinc-500"}`}
                />
                <span className="text-card-foreground">{item.title}</span>
              </div>
            ))}
          </div>
        )}
        <Button
          onClick={handleReset}
          variant="ghost"
          size="sm"
          className="mt-3 rounded-lg text-xs text-muted-foreground"
        >
          Dismiss
        </Button>
      </div>
    );
  }

  // Preview: show proposed schedule with confirm/cancel
  return (
    <div className="rounded-2xl border border-border bg-secondary p-4">
      <p className="mb-3 text-[10px] font-[800] uppercase tracking-[0.14em] text-muted-foreground">
        Schedule Preview
      </p>

      {/* Scheduled tasks */}
      {result.scheduled.length > 0 && (
        <div className="mb-3 space-y-1.5">
          {result.scheduled.map((item) => (
            <div key={item.taskId} className="flex items-center gap-2.5">
              <CalendarPlus className="h-3 w-3 shrink-0 text-green-400" />
              <span className="w-[110px] shrink-0 tabular-nums text-[11px] text-muted-foreground">
                {formatTime(item.start)} – {formatTime(item.end)}
              </span>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRIORITY_DOT[item.priority] ?? "bg-zinc-500"}`}
              />
              <span className="text-[12px] text-card-foreground">{item.title}</span>
              <Badge
                variant="outline"
                className="ml-auto rounded-md px-1.5 py-0 text-[9px] text-muted-foreground"
              >
                {PRIORITY_LABELS[item.priority]} · {item.durationMinutes}m
              </Badge>
            </div>
          ))}
        </div>
      )}

      {/* Unscheduled tasks */}
      {result.unscheduled.length > 0 && (
        <div className="mb-3 space-y-1.5">
          {result.unscheduled.map((item) => (
            <div key={item.taskId} className="flex items-center gap-2.5 opacity-60">
              <XCircle className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span className="text-[12px] text-muted-foreground">{item.title}</span>
              <span className="ml-auto text-[10px] text-muted-foreground">
                {item.reason}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Open slots summary */}
      {result.openSlots.length > 0 && (
        <p className="mb-3 flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <Clock className="h-2.5 w-2.5" />
          {result.openSlots.length} open slot{result.openSlots.length !== 1 ? "s" : ""} found (
          {result.openSlots.reduce((sum, s) => sum + s.durationMinutes, 0)} min total)
        </p>
      )}

      {/* Actions */}
      <div className="flex gap-2">
        <Button
          onClick={handleReset}
          variant="ghost"
          size="sm"
          className="rounded-xl text-xs"
        >
          Cancel
        </Button>
        {result.scheduled.length > 0 && (
          <Button
            onClick={handleCommit}
            size="sm"
            className="gap-1.5 rounded-xl text-xs"
          >
            <CalendarPlus className="h-3 w-3" />
            Confirm & Schedule {result.scheduled.length} task
            {result.scheduled.length !== 1 ? "s" : ""}
          </Button>
        )}
      </div>
    </div>
  );
}
