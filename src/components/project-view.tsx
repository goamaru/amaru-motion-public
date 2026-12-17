"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ProjectHeader, ProjectSignal } from "@/components/project-header";
import { ProjectWorkspace } from "@/components/project-workspace";
import { ProjectTimeline } from "@/components/project-timeline";
import {
  FOCUS_SECONDS,
  ProjectFocusStep,
  ProjectPhaseCard,
  toggledTimer,
  type FocusTimer,
  type PhaseActions,
} from "@/components/project-phase-card";
import { ProjectTaskDraft } from "@/components/project-task-draft";
import { toneClass } from "@/components/project-plan-parts";
import {
  deriveProjectPlan,
  planDateLabel,
  planDayKey,
  PROJECTS_CHANGED_EVENT,
  type PhaseView,
  type PlanTask,
  type ProjectOpenRequest,
} from "@/lib/project-plan";
import { useProjectPlan } from "@/lib/use-project-plan";
import { updateTask } from "@/lib/task-actions";
import { projectKittContext, type KittContext } from "@/lib/kitt-handoff";
import type { Project, Task } from "@/lib/types";

interface ProjectViewProps {
  initialProject: Project;
  backLabel?: string;
  onBack?: () => void;
  onProjectChanged?: (project: Project) => void;
  onProjectRemoved?: () => void;
  /** Another screen asking for a phase of this project, or for Focus on it. */
  openRequest?: ProjectOpenRequest | null;
  /** Opens KITT with this project as context. */
  onAskKitt?: (context: KittContext) => void;
}

function findTask(tasks: PlanTask[], taskId: string): PlanTask | null {
  for (const task of tasks) {
    if (task.id === taskId) return task;
    const found = findTask(task.subtasks, taskId);
    if (found) return found;
  }
  return null;
}

const freshTimer = (taskId: string): FocusTimer => ({ taskId, remaining: FOCUS_SECONDS, endAt: 0, running: false });

/**
 * One project: its header and status, the line saying what needs Arturo, the
 * timeline (or Focus on one step of it), and the full task list. Everything
 * reads one plan, so finishing a task anywhere updates the pills, the counts,
 * the header and Home together, and a warning stays until its cause is done.
 */
export function ProjectView({
  initialProject,
  backLabel,
  onBack,
  onProjectChanged,
  onProjectRemoved,
  openRequest = null,
  onAskKitt,
}: ProjectViewProps) {
  const [project, setProject] = useState(initialProject);
  const [addTaskRequest, setAddTaskRequest] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const plan = useProjectPlan(initialProject.id, refreshToken);
  const view = useMemo(
    () => (plan.data ? deriveProjectPlan(project, plan.data.phases, plan.data) : null),
    [project, plan.data]
  );
  const [selectedPhaseId, setSelectedPhaseId] = useState<string | null>(null);
  const [focus, setFocus] = useState(false);
  // Asks the timeline to bring the open phase into view; `focus` also moves keyboard focus to its pill.
  const [reveal, setReveal] = useState({ token: 0, focus: false });
  const revealPhase = (focusPill = false) => setReveal((current) => ({ token: current.token + 1, focus: focusPill }));
  const [draftTaskId, setDraftTaskId] = useState<string | null>(null);
  const [timer, setTimer] = useState<FocusTimer>(() => freshTimer(""));
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null);
  const [celebratePhaseId, setCelebratePhaseId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; undo?: { taskId: string; status: Task["status"] } } | null>(null);

  useEffect(() => {
    setProject(initialProject);
  }, [initialProject]);

  const refreshProject = useCallback(async () => {
    try {
      const response = await fetch(`/api/projects/${initialProject.id}`);
      if (!response.ok) return;
      const refreshedProject = (await response.json()) as Project;
      setProject(refreshedProject);
      onProjectChanged?.(refreshedProject);
    } catch {
      // Keep the last known project shell usable if a background refresh fails.
    }
  }, [initialProject.id, onProjectChanged]);

  useEffect(() => {
    if (
      initialProject.total_tasks === undefined ||
      initialProject.done_tasks === undefined
    ) {
      void refreshProject();
    }
  }, [initialProject.done_tasks, initialProject.total_tasks, refreshProject]);

  /*
   * Once the plan is in: a request from another screen opens its phase (in Focus
   * when it asked); otherwise the phase holding the next step opens, once.
   */
  const handledRequest = useRef<string | null>(null);
  const openedFirst = useRef(false);
  useEffect(() => {
    if (!view) return;
    if (openRequest && openRequest.projectId === initialProject.id && handledRequest.current !== openRequest.requestId) {
      handledRequest.current = openRequest.requestId;
      openedFirst.current = true;
      const asked = openRequest.phaseId && view.phases.some((phase) => phase.id === openRequest.phaseId);
      setSelectedPhaseId(asked ? openRequest.phaseId! : view.next?.phaseId ?? null);
      setFocus(Boolean(openRequest.focus) && view.total > 0);
      setDraftTaskId(null);
      revealPhase();
      return;
    }
    if (!openedFirst.current) {
      openedFirst.current = true;
      setSelectedPhaseId((current) => current ?? view.next?.phaseId ?? null);
    }
  }, [view, openRequest, initialProject.id]);

  const handleDataChanged = useCallback(() => {
    setRefreshToken((current) => current + 1);
    void refreshProject();
    window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
  }, [refreshProject]);

  function handleProjectChanged(updatedProject: Project) {
    setProject(updatedProject);
    onProjectChanged?.(updatedProject);
  }

  /*
   * Finishing (or reopening) a task shows at once, then the server's answer
   * reloads the plan, the task list and the header. Only this changes status:
   * opening a phase, Focus, the timer, KITT and drafts never do. If the save
   * fails, the task is put back at once, so a reload that fails too can't leave
   * it looking done.
   */
  async function setTaskStatus(taskId: string, status: Task["status"]) {
    if (pendingTaskId || !plan.data || !view) return;
    const task = findTask(plan.data.phases, taskId);
    const phase = view.phases.find((candidate) =>
      candidate.id === taskId || findTask(plan.data!.phases.find((bar) => bar.id === candidate.id)?.subtasks ?? [], taskId)
    );
    if (!task) return;
    const previous = task.status;
    setPendingTaskId(taskId);
    setFeedback(null);
    plan.setTaskStatus(taskId, status);
    const saved = await updateTask(taskId, { status }).catch(() => false);
    setPendingTaskId(null);
    if (!saved) {
      plan.setTaskStatus(taskId, previous);
      void plan.reload();
      setFeedback({ text: `Couldn't save "${task.title}". Nothing changed; try again.` });
      return;
    }
    if (status === "done") {
      if (phase) {
        setCelebratePhaseId(phase.id);
        window.setTimeout(() => setCelebratePhaseId((current) => (current === phase.id ? null : current)), 700);
      }
      if (draftTaskId === taskId) setDraftTaskId(null);
      if (timer.taskId === taskId) setTimer(freshTimer(""));
      const count = phase ? ` ${phase.title}: ${Math.min(phase.total, phase.done + 1)} of ${phase.total} done.` : "";
      // Undo puts back the status it had: scheduled or in progress, not just "pending".
      setFeedback({ text: `"${task.title}" is done.${count}`, undo: { taskId, status: previous === "done" ? "pending" : previous } });
    } else {
      setFeedback({ text: `"${task.title}" is open again.` });
    }
    handleDataChanged();
  }

  const setTaskDone = (taskId: string, done: boolean) => setTaskStatus(taskId, done ? "done" : "pending");

  function selectPhase(phaseId: string | null) {
    setSelectedPhaseId(phaseId);
    setDraftTaskId(null);
  }

  function toggleFocus() {
    if (!view) return;
    if (!focus && !selectedPhaseId) {
      setSelectedPhaseId(view.next?.phaseId ?? view.phases.find((phase) => phase.tone !== "complete")?.id ?? null);
    }
    setFocus(!focus);
    revealPhase();
  }

  function toggleTimer(taskId: string) {
    const next = toggledTimer(timer, taskId);
    setTimer(next);
    setFeedback({ text: next.running ? "Focus timer started. Pause whenever you need." : "Focus timer paused." });
  }

  const timerFinished = useCallback(() => {
    setTimer((current) => ({ ...current, remaining: 0, running: false }));
    setFeedback({ text: "Ten minutes are up. Keep going, take a break, or mark the task done." });
  }, []);

  function renderDetail(phase: PhaseView, actions: PhaseActions) {
    const step = phase.next;
    const draftOpen = Boolean(step?.emailMessageId && draftTaskId === step.taskId);
    const draft =
      draftOpen && step?.emailMessageId ? (
        <ProjectTaskDraft key={step.taskId} taskId={step.taskId} messageId={step.emailMessageId} onClose={() => setDraftTaskId(null)} />
      ) : null;
    const toggleDraft = (taskId: string) => setDraftTaskId((current) => (current === taskId ? null : taskId));

    const index = view ? view.phases.findIndex((candidate) => candidate.id === phase.id) : -1;
    const nextPhase = view
      ? view.phases.slice(index + 1).find((candidate) => candidate.tone !== "complete") ??
        view.phases.find((candidate) => candidate.tone !== "complete" && candidate.id !== phase.id) ??
        null
      : null;
    // The button that asked is gone once the phase changes, so focus follows to the new phase's pill.
    const openPhase = (phaseId: string) => {
      selectPhase(phaseId);
      revealPhase(true);
    };

    if (focus && view) {
      return (
        <ProjectFocusStep
          phase={phase}
          pending={pendingTaskId !== null}
          timer={step && timer.taskId === step.taskId ? timer : freshTimer(step?.taskId ?? "")}
          draftOpen={draftOpen}
          draft={draft}
          nextPhase={nextPhase}
          onToggleTask={(taskId, done) => void setTaskDone(taskId, done)}
          onToggleDraft={toggleDraft}
          onTimer={() => step && toggleTimer(step.taskId)}
          onTimerFinished={timerFinished}
          onOpenPhase={openPhase}
        />
      );
    }
    return (
      <ProjectPhaseCard
        phase={phase}
        pending={pendingTaskId !== null}
        draftOpen={draftOpen}
        draft={draft}
        actions={actions}
        nextPhase={nextPhase}
        onOpenPhase={openPhase}
        onToggleTask={(taskId, done) => void setTaskDone(taskId, done)}
        onToggleDraft={toggleDraft}
        onFocus={() => {
          setSelectedPhaseId(phase.id);
          setFocus(true);
          revealPhase();
        }}
      />
    );
  }

  // KITT hears about the step on screen: the focused one, else the project's next.
  const focusedStep = focus ? view?.phases.find((phase) => phase.id === selectedPhaseId)?.next ?? null : null;
  const kittStep = focusedStep ?? view?.next ?? null;
  const dueKey = plan.data ? planDayKey(project.deadline, plan.data.timeZone) : null;
  const askKitt =
    onAskKitt && view
      ? () =>
          onAskKitt(
            projectKittContext({
              name: project.name,
              due: dueKey ? planDateLabel(dueKey, true) : "No deadline",
              status: view.label,
              reason: view.reason,
              done: view.done,
              total: view.total,
              phases: view.phases.map((phase) => ({ title: phase.title, label: phase.label, done: phase.done, total: phase.total })),
              step: kittStep
                ? { title: kittStep.title, phase: kittStep.phaseTitle, due: kittStep.due?.label ?? kittStep.starts, waitingOn: kittStep.waitingOn }
                : null,
            })
          )
      : undefined;

  return (
    <div className={`pp-view pp-scope${view ? ` ${toneClass(view.tone)}` : ""}`}>
      <ProjectHeader
        project={project}
        status={view}
        clock={plan.data}
        focus={focus}
        onToggleFocus={toggleFocus}
        onAskKitt={askKitt}
        backLabel={backLabel}
        onBack={onBack}
        onAddTask={() => setAddTaskRequest((current) => current + 1)}
        onProjectChanged={handleProjectChanged}
        onProjectRemoved={onProjectRemoved}
      />
      {view && !focus && project.status !== "archived" && (
        <ProjectSignal
          view={view}
          onAddTask={() => setAddTaskRequest((current) => current + 1)}
          onOpenNext={() => {
            if (!view.next) return;
            selectPhase(view.next.phaseId);
            revealPhase(true);
          }}
        />
      )}
      <p className="pp-feedback" aria-live="polite">
        {feedback?.text}
        {feedback?.undo && (
          <button type="button" onClick={() => void setTaskStatus(feedback.undo!.taskId, feedback.undo!.status)} disabled={pendingTaskId !== null}>
            Undo
          </button>
        )}
      </p>
      <ProjectWorkspace projectId={project.id} refreshToken={refreshToken} onDataChanged={handleDataChanged}>
        <ProjectTimeline
          projectId={project.id}
          project={project}
          plan={plan}
          view={view}
          selectedPhaseId={selectedPhaseId}
          onSelectPhase={selectPhase}
          focus={focus}
          wideCard={draftTaskId !== null && view?.phases.find((phase) => phase.id === selectedPhaseId)?.next?.taskId === draftTaskId}
          celebratePhaseId={celebratePhaseId}
          revealToken={reveal.token}
          focusOnReveal={reveal.focus}
          renderDetail={renderDetail}
          addTaskRequest={addTaskRequest}
          onDataChanged={handleDataChanged}
        />
      </ProjectWorkspace>
    </div>
  );
}
