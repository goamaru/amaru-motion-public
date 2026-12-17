"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PlanTask, ProjectPlanResponse } from "./project-plan";
import type { Task } from "./types";

export interface ProjectPlanState {
  /** The last plan that loaded. Kept through a failed refresh, so the timeline never blanks. */
  data: ProjectPlanResponse | null;
  /** Nothing has loaded yet. */
  loading: boolean;
  /** The latest load failed. */
  error: string | null;
  reload: () => Promise<void>;
  /** Shows a task's new status at once; the next load confirms or corrects it. */
  setTaskStatus: (taskId: string, status: Task["status"]) => void;
}

function withStatus(tasks: PlanTask[], taskId: string, status: Task["status"]): PlanTask[] {
  return tasks.map((task) =>
    task.id === taskId
      ? { ...task, status }
      : { ...task, subtasks: withStatus(task.subtasks, taskId, status) }
  );
}

/** One project's plan from /api/projects/[id]/timeline, loaded again whenever `refreshToken` moves. */
export function useProjectPlan(projectId: string, refreshToken: number): ProjectPlanState {
  const [data, setData] = useState<ProjectPlanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may land, so a slow answer can't overwrite a later one.
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const call = ++latest.current;
    try {
      const res = await fetch(`/api/projects/${projectId}/timeline`);
      const body = (await res.json().catch(() => null)) as ProjectPlanResponse | { error?: string } | null;
      if (!res.ok || !body || !("phases" in body) || !Array.isArray(body.phases)) {
        throw new Error((body && "error" in body && body.error) || "Couldn't load the timeline");
      }
      if (call !== latest.current) return;
      setData(body);
      setError(null);
    } catch (err) {
      if (call !== latest.current) return;
      setError(err instanceof Error ? err.message : "Couldn't load the timeline");
    } finally {
      if (call === latest.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void reload();
  }, [reload, refreshToken]);

  const setTaskStatus = useCallback((taskId: string, status: Task["status"]) => {
    setData((current) => (current ? { ...current, phases: withStatus(current.phases, taskId, status) } : current));
  }, []);

  return { data, loading, error, reload, setTaskStatus };
}
