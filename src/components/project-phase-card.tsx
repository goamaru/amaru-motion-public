"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  CheckCheck,
  Clock3,
  Crosshair,
  Pause,
  Pencil,
  Play,
  Trash2,
  WandSparkles,
} from "lucide-react";
import { planDateLabel, type PhaseView, type PlanStep } from "@/lib/project-plan";
import { ToneIcon } from "./project-plan-parts";
import { TaskLinkedEmails } from "./task-linked-emails";

/** What a phase's card offers besides its task: the timeline's own edits. */
export interface PhaseActions {
  editDates: () => void;
  deletePhase: () => void;
  deleting: boolean;
}

/** A ten-minute focus timer for one task. Only Arturo starts it; running out finishes nothing. */
export interface FocusTimer {
  taskId: string;
  /** Seconds left when last paused. */
  remaining: number;
  /** When it runs out, while running. */
  endAt: number;
  running: boolean;
}

export const FOCUS_SECONDS = 600;

/** "A, B and C"; past three, "A, B and 2 more". */
const list = (items: string[]) =>
  items.length <= 3
    ? items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
    : `${items.slice(0, 2).join(", ")} and ${items.length - 2} more`;

/** "Estimate · Due tomorrow · Waiting on …": what is known about the step, nothing made up. */
function StepFacts({ step, risky }: { step: PlanStep; risky: boolean }) {
  const parts: ReactNode[] = [];
  if (step.estimate) parts.push(step.estimate);
  if (step.due) parts.push(<span key="due" className={risky ? "pp-due" : undefined}>{step.due.label}</span>);
  else if (step.starts) parts.push(step.starts);
  else parts.push("No deadline set");
  if (step.waitingOn.length) parts.push(`Waiting on ${list(step.waitingOn)}`);
  return (
    <span className="pp-task-sub">
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 && " · "}
          {part}
        </span>
      ))}
    </span>
  );
}

function finishedLine(phase: PhaseView): string | null {
  if (!phase.finished.length) return null;
  return `${list(phase.finished)} finished`;
}

const isRisky = (phase: PhaseView) => phase.tone === "attention" || phase.tone === "action";

/** The card under an open pill: what the phase needs next, and how it stands. */
export function ProjectPhaseCard({
  phase,
  pending,
  draftOpen,
  draft,
  actions,
  nextPhase,
  onToggleTask,
  onToggleDraft,
  onFocus,
  onOpenPhase,
}: {
  phase: PhaseView;
  /** A task of this phase is being saved. */
  pending: boolean;
  draftOpen: boolean;
  draft: ReactNode;
  actions: PhaseActions;
  /** Where the work goes once this phase is done. */
  nextPhase: PhaseView | null;
  onToggleTask: (taskId: string, done: boolean) => void;
  onToggleDraft: (taskId: string) => void;
  onFocus: () => void;
  onOpenPhase: (phaseId: string) => void;
}) {
  const step = phase.next;
  const left = phase.total - phase.done;
  const finished = finishedLine(phase);
  const waiting = Boolean(step?.waitingOn.length);

  return (
    <>
      <div className="pp-detail-head">
        <span>{`${phase.title} · ${phase.label}`.toUpperCase()}</span>
        <span>{`${phase.done} / ${phase.total}${phase.endKey ? ` · Ends ${planDateLabel(phase.endKey)}` : ""}`}</span>
      </div>
      {phase.reason && (
        <p className="pp-reason">
          <ToneIcon tone={phase.tone} />
          {phase.reason}
        </p>
      )}
      {step ? (
        <div className="pp-task-row">
          <label className="pp-task">
            <input
              type="checkbox"
              checked={false}
              disabled={pending || waiting}
              onChange={() => onToggleTask(step.taskId, true)}
              aria-labelledby={`pp-name-${step.taskId}`}
              aria-describedby={`pp-step-${step.taskId}`}
              title={waiting ? `Waiting on ${list(step.waitingOn)}` : undefined}
            />
            <span>
              <span className="pp-task-name" id={`pp-name-${step.taskId}`}>{step.title}</span>
              <span id={`pp-step-${step.taskId}`}>
                <StepFacts step={step} risky={isRisky(phase)} />
              </span>
              {left === 1 && <span className="pp-task-sub">{`The last task left in ${phase.title}`}</span>}
            </span>
          </label>
          <div className="pp-actions">
            {step.emailMessageId && (
              <button type="button" className={`pp-btn${isRisky(phase) ? " is-primary" : ""}`} aria-expanded={draftOpen} onClick={() => onToggleDraft(step.taskId)}>
                <WandSparkles aria-hidden="true" />
                Draft with AI
              </button>
            )}
            <button type="button" className="pp-btn" onClick={onFocus}>
              <Crosshair aria-hidden="true" />
              Focus on this
            </button>
          </div>
        </div>
      ) : (
        <div className="pp-task-row">
          <p className="pp-task-sub" style={{ margin: 0 }}>
            {phase.tone === "complete"
              ? `All ${phase.total} ${phase.total === 1 ? "task is" : "tasks are"} done.`
              : "Every open task here is waiting on its own sub-tasks."}
          </p>
          {phase.tone === "complete" && nextPhase && (
            <button type="button" className="pp-btn" onClick={() => onOpenPhase(nextPhase.id)}>
              {`Open ${nextPhase.title}`}
              <ArrowRight aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {draftOpen && draft}
      {step && (
        <TaskLinkedEmails taskId={step.taskId} sourceMessageId={step.emailMessageId} hideWhenEmpty />
      )}
      {finished && (
        <p className="pp-finished">
          <CheckCheck aria-hidden="true" />
          {finished}
        </p>
      )}
      <div className="pp-detail-tools">
        <button type="button" className="pp-btn is-quiet" onClick={actions.editDates}>
          <Pencil aria-hidden="true" />
          Edit dates
        </button>
        <button
          type="button"
          className="pp-btn is-quiet is-danger"
          onClick={actions.deletePhase}
          disabled={actions.deleting}
          title="Delete main task"
          aria-label={`Delete main task "${phase.title}"`}
        >
          <Trash2 aria-hidden="true" />
          Delete
        </button>
      </div>
    </>
  );
}

function clockText(seconds: number) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Seconds left on a timer right now. */
export function timerRemaining(timer: FocusTimer, now = Date.now()): number {
  return timer.running ? Math.max(0, Math.ceil((timer.endAt - now) / 1000)) : timer.remaining;
}

/** The timer for `taskId` after Start, Pause or Resume: a paused one keeps what was left. */
export function toggledTimer(current: FocusTimer, taskId: string, now = Date.now()): FocusTimer {
  const timer = current.taskId === taskId ? current : { taskId, remaining: FOCUS_SECONDS, endAt: 0, running: false };
  if (timer.running) return { ...timer, remaining: timerRemaining(timer, now), running: false };
  const remaining = timer.remaining > 0 ? timer.remaining : FOCUS_SECONDS;
  return { taskId, remaining, endAt: now + remaining * 1000, running: true };
}

function TimerControl({ timer, onToggle, onFinished }: { timer: FocusTimer; onToggle: () => void; onFinished: () => void }) {
  const [, tick] = useState(0);
  const left = timerRemaining(timer);
  useEffect(() => {
    if (!timer.running) return;
    const interval = setInterval(() => {
      if (timerRemaining(timer) === 0) onFinished();
      else tick((n) => n + 1);
    }, 500);
    return () => clearInterval(interval);
  }, [timer, onFinished]);

  return (
    <div className="pp-timer">
      <span>
        <span aria-live="off">{clockText(left)}</span>
        <small>Optional focus timer</small>
      </span>
      <button type="button" className="pp-btn" onClick={onToggle}>
        {timer.running ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        {timer.running ? "Pause" : left < FOCUS_SECONDS && left > 0 ? "Resume" : "Start"}
      </button>
    </div>
  );
}

/** Why this step matters, from the plan itself: its date, who waits on it, what's left. */
function whyItMatters(step: PlanStep, phase: PhaseView): string {
  const parts: string[] = [];
  if (step.due) parts.push(step.due.days < 0 ? `It is ${step.due.label}.` : `${step.due.label}.`);
  if (step.unblocks.length) parts.push(`${list(step.unblocks)} ${step.unblocks.length === 1 ? "is" : "are"} waiting on it.`);
  if (step.waitingOn.length) parts.push(`It is waiting on ${list(step.waitingOn)}.`);
  const left = phase.total - phase.done;
  parts.push(left === 1 ? `It is the last task left in ${phase.title}.` : `${left} tasks are left in ${phase.title}.`);
  return parts.join(" ");
}

const NOTES_SHOWN = 280;

/** Focus: the selected phase's task, large, with only what helps do it. */
export function ProjectFocusStep({
  phase,
  pending,
  timer,
  draftOpen,
  draft,
  nextPhase,
  onToggleTask,
  onToggleDraft,
  onTimer,
  onTimerFinished,
  onOpenPhase,
}: {
  phase: PhaseView;
  pending: boolean;
  timer: FocusTimer;
  draftOpen: boolean;
  draft: ReactNode;
  /** The phase to go to once this one is done. */
  nextPhase: PhaseView | null;
  onToggleTask: (taskId: string, done: boolean) => void;
  onToggleDraft: (taskId: string) => void;
  onTimer: () => void;
  onTimerFinished: () => void;
  onOpenPhase: (phaseId: string) => void;
}) {
  const step = phase.next;
  const waiting = Boolean(step?.waitingOn.length);
  const notes = step?.notes && step.notes.length > NOTES_SHOWN ? `${step.notes.slice(0, NOTES_SHOWN).trimEnd()}…` : step?.notes;

  return (
    <>
      <div className="pp-detail-head">
        <span>{`${phase.title} · ${phase.label}`.toUpperCase()}</span>
        <span>{`${phase.done} / ${phase.total}`}</span>
      </div>
      {step ? (
        <>
          <h3 className="pp-focus-title">{step.title}</h3>
          <p className="pp-focus-why">{whyItMatters(step, phase)}</p>
          {notes && <p className="pp-notes" aria-label="Your notes">{notes}</p>}
          <div className="pp-meta" style={{ marginTop: 13 }}>
            {step.estimate && (
              <span>
                <Clock3 aria-hidden="true" />
                {`${step.estimate} estimate`}
              </span>
            )}
            <StepFacts step={{ ...step, estimate: null }} risky={isRisky(phase)} />
          </div>
          <div className="pp-focus-tools">
            <TimerControl timer={timer} onToggle={onTimer} onFinished={onTimerFinished} />
            <div className="pp-actions">
              {step.emailMessageId && (
                <button type="button" className="pp-btn" aria-expanded={draftOpen} onClick={() => onToggleDraft(step.taskId)}>
                  <WandSparkles aria-hidden="true" />
                  Draft with AI
                </button>
              )}
              <button
                type="button"
                className="pp-btn is-primary"
                disabled={pending || waiting}
                title={waiting ? `Waiting on ${list(step.waitingOn)}` : undefined}
                onClick={() => onToggleTask(step.taskId, true)}
              >
                <CheckCheck aria-hidden="true" />
                Mark done
              </button>
            </div>
          </div>
          {draftOpen && draft}
          {step && (
            <TaskLinkedEmails taskId={step.taskId} sourceMessageId={step.emailMessageId} hideWhenEmpty />
          )}
          {phase.then && (
            <p className="pp-then">
              <ArrowDownRight aria-hidden="true" />
              {`Then: ${phase.then.title}${phase.then.phaseId !== phase.id ? ` (${phase.then.phaseTitle})` : ""}`}
            </p>
          )}
        </>
      ) : (
        <>
          <h3 className="pp-focus-title">
            {phase.tone === "complete" ? `Every task in ${phase.title} is done.` : `Nothing in ${phase.title} can be done yet.`}
          </h3>
          {finishedLine(phase) && <p className="pp-focus-why">{finishedLine(phase)}.</p>}
          {nextPhase && (
            <div className="pp-focus-tools">
              <span className="pp-done-note">
                <CheckCheck aria-hidden="true" />
                {`${phase.done} of ${phase.total} finished`}
              </span>
              <button type="button" className="pp-btn is-primary" onClick={() => onOpenPhase(nextPhase.id)}>
                {`Open ${nextPhase.title}`}
                <ArrowRight aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
