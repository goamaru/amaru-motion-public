"use client";

import type { CSSProperties, FormEvent, KeyboardEvent, ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  axisTicks,
  placeDetail,
  placePill,
  planAxis,
  planDateLabel,
  planDayKey,
  PLAN_TONE_LABEL,
  type PhaseView,
  type PlanPhase,
  type ProjectPlanView,
} from "@/lib/project-plan";
import type { ProjectPlanState } from "@/lib/use-project-plan";
import { toDateInputValue } from "@/lib/date-utils";
import type { Project } from "@/lib/types";
import { PlanSegments, toneClass } from "./project-plan-parts";
import type { PhaseActions } from "./project-phase-card";
import { ProjectAddStep } from "./project-add-step";

/* ─── Card widths (the approved mockup's) ────────────── */

/** An ordinary phase's card. */
const CARD_WIDTH = 460;
/** The current or flagged phase's card, which carries its task's actions. */
const WIDE_CARD_WIDTH = 575;
/** Room for a draft being written. */
const DRAFT_CARD_WIDTH = 760;
/** Under this chart width the axis shows four dates instead of seven. */
const NARROW_CHART = 650;

function flattenCount(phase: PlanPhase): number {
  return phase.subtasks.reduce((sum, sub) => sum + 1 + flattenCount(sub), 0);
}

/**
 * The project's timeline: its phases as rounded, staggered pills on a dated
 * chart, each coloured by its own status, with the Today line, the deadline and
 * the runway between them. A pill opens its card underneath — the phase's next
 * task and how it stands — kept inside the chart with its connector on the pill.
 * The card's content comes from `renderDetail`, so Focus can draw its own.
 */
export function ProjectTimeline({
  projectId,
  project,
  plan,
  view,
  selectedPhaseId,
  onSelectPhase,
  focus,
  wideCard,
  celebratePhaseId,
  revealToken,
  focusOnReveal = false,
  renderDetail,
  addTaskRequest = 0,
  onDataChanged,
}: {
  projectId: string;
  project: Pick<Project, "deadline" | "start_date">;
  plan: ProjectPlanState;
  view: ProjectPlanView | null;
  selectedPhaseId: string | null;
  onSelectPhase: (phaseId: string | null) => void;
  focus: boolean;
  /** The open card holds a draft, so it gets the room for one. */
  wideCard: boolean;
  /** A phase whose work just moved, for a brief ring. */
  celebratePhaseId: string | null;
  /** Moves when the open phase should be scrolled into view. */
  revealToken: number;
  /** That reveal also moves keyboard focus to the phase's pill (the control that asked is gone). */
  focusOnReveal?: boolean;
  renderDetail: (phase: PhaseView, actions: PhaseActions) => ReactNode;
  addTaskRequest?: number;
  onDataChanged?: () => void;
}) {
  const [chartWidth, setChartWidth] = useState(0);
  const [addingMainTask, setAddingMainTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskStart, setNewTaskStart] = useState("");
  const [newTaskEnd, setNewTaskEnd] = useState("");
  const [savingTask, setSavingTask] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editingBarId, setEditingBarId] = useState<string | null>(null);
  const [editStart, setEditStart] = useState("");
  const [editEnd, setEditEnd] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [deletingBarId, setDeletingBarId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const addTaskFormRef = useRef<HTMLFormElement>(null);
  const handledAddTaskRequestRef = useRef(addTaskRequest);
  const pillRefs = useRef(new Map<string, HTMLButtonElement>());
  const laneRefs = useRef(new Map<string, HTMLDivElement>());
  const keepPillVisible = useRef<string | null>(null);

  // Closing a card above the clicked pill moves that pill upwards. Keep its
  // name visible after React lays out the new card, without animating the page.
  useLayoutEffect(() => {
    const id = keepPillVisible.current;
    if (!id) return;
    keepPillVisible.current = null;
    pillRefs.current.get(id)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [selectedPhaseId]);

  function togglePill(phaseId: string) {
    keepPillVisible.current = phaseId;
    onSelectPhase(selectedPhaseId === phaseId ? null : phaseId);
  }

  const startDate = toDateInputValue(project.start_date);
  const deadline = toDateInputValue(project.deadline);

  useEffect(() => {
    if (addTaskRequest <= handledAddTaskRequestRef.current) return;
    handledAddTaskRequestRef.current = addTaskRequest;
    setCreateError(null);
    if (startDate) setNewTaskStart(startDate);
    if (deadline) setNewTaskEnd(deadline);
    setAddingMainTask(true);
    requestAnimationFrame(() => {
      addTaskFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [addTaskRequest, deadline, startDate]);

  /*
   * The chart's width in pixels places the pills and cards. Measured whenever it
   * changes, and again when the screen comes back from being hidden: a hidden
   * screen measures 0, which is never used as a layout width.
   */
  const observer = useRef<ResizeObserver | null>(null);
  const stageRef = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    const measure = () => {
      const width = Math.round(element.getBoundingClientRect().width);
      if (width > 0) setChartWidth(width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(measure);
    observer.current.observe(element);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);

  // Each ask is answered once: coming back to a hidden screen runs this again, and must not scroll.
  const revealed = useRef(0);
  useEffect(() => {
    if (!revealToken || revealed.current === revealToken || !selectedPhaseId || !plan.data) return;
    revealed.current = revealToken;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const target = laneRefs.current.get(selectedPhaseId) ?? pillRefs.current.get(selectedPhaseId);
    target?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    if (focusOnReveal) pillRefs.current.get(selectedPhaseId)?.focus({ preventScroll: true });
  }, [revealToken, focusOnReveal, selectedPhaseId, plan.data]);

  const phases = plan.data?.phases ?? [];
  const clock = plan.data;

  function startEditingBar(bar: PlanPhase) {
    setEditingBarId(bar.id);
    setEditStart(toDateInputValue(bar.planned_start));
    setEditEnd(toDateInputValue(bar.planned_end));
    setEditError(null);
  }

  async function addMainTask(event: FormEvent) {
    event.preventDefault();
    if (!newTaskTitle.trim() || savingTask) return;
    setSavingTask(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTaskTitle.trim(),
          project_id: projectId,
          priority: 3,
          planned_start: newTaskStart || null,
          planned_end: newTaskEnd || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreateError(data.error ?? "Failed to create main task");
        return;
      }
      setNewTaskTitle("");
      setNewTaskStart("");
      setNewTaskEnd("");
      setAddingMainTask(false);
      onDataChanged?.();
    } catch (error) {
      console.error("Create main task failed:", error);
      setCreateError("Failed to create main task");
    } finally {
      setSavingTask(false);
    }
  }

  async function saveBarDates(event: FormEvent) {
    event.preventDefault();
    if (!editingBarId || savingEdit) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/tasks/${editingBarId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planned_start: editStart || null,
          planned_end: editEnd || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setEditError(data.error ?? "Failed to save dates");
        return;
      }
      setEditingBarId(null);
      onDataChanged?.();
    } catch (error) {
      console.error("Save bar dates failed:", error);
      setEditError("Failed to save dates");
    } finally {
      setSavingEdit(false);
    }
  }

  async function deleteMainTask(bar: PlanPhase) {
    const descendantCount = flattenCount(bar);
    const childCopy =
      descendantCount > 0
        ? ` and ${descendantCount} child task${descendantCount === 1 ? "" : "s"}`
        : "";
    const confirmed = window.confirm(
      `Delete main task "${bar.title}"${childCopy}? This cannot be undone.`
    );
    if (!confirmed || deletingBarId) return;

    setDeletingBarId(bar.id);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/tasks/${bar.id}`, { method: "DELETE" });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setDeleteError(payload?.error ?? "Failed to delete main task");
        return;
      }
      if (selectedPhaseId === bar.id) onSelectPhase(null);
      setEditingBarId((current) => (current === bar.id ? null : current));
      onDataChanged?.();
    } catch (error) {
      console.error("Delete main task failed:", error);
      setDeleteError("Failed to delete main task");
    } finally {
      setDeletingBarId(null);
    }
  }

  function openAddForm() {
    setCreateError(null);
    if (startDate) setNewTaskStart(startDate);
    if (deadline) setNewTaskEnd(deadline);
    setAddingMainTask(true);
  }

  function actionsFor(bar: PlanPhase): PhaseActions {
    return {
      editDates: () => (editingBarId === bar.id ? setEditingBarId(null) : startEditingBar(bar)),
      deletePhase: () => void deleteMainTask(bar),
      deleting: deletingBarId !== null,
    };
  }

  // Escape closes an open card and puts focus back on its pill.
  function closeOnEscape(event: KeyboardEvent, phaseId: string) {
    if (event.key !== "Escape" || selectedPhaseId !== phaseId) return;
    event.stopPropagation();
    onSelectPhase(null);
    pillRefs.current.get(phaseId)?.focus();
  }

  const datesForm = (
    <form onSubmit={saveBarDates} className="pp-dates" aria-label="Phase dates">
      <label>
        Start
        <input type="date" value={editStart} onChange={(event) => setEditStart(event.target.value)} />
      </label>
      <label>
        End
        <input type="date" value={editEnd} onChange={(event) => setEditEnd(event.target.value)} />
      </label>
      <button type="submit" className="pp-btn" disabled={savingEdit}>
        {savingEdit ? "Saving…" : "Save dates"}
      </button>
      <button
        type="button"
        className="pp-btn is-quiet"
        onClick={() => {
          setEditError(null);
          setEditingBarId(null);
        }}
      >
        Cancel
      </button>
      {editError && <p className="pp-error" style={{ width: "100%" }}>{editError}</p>}
    </form>
  );

  const addForm = addingMainTask ? (
    <div className="pp-add">
      <form ref={addTaskFormRef} onSubmit={addMainTask} aria-label="New main task">
        <input
          className="pp-input"
          value={newTaskTitle}
          onChange={(event) => setNewTaskTitle(event.target.value)}
          placeholder="Main task title…"
          aria-label="Main task title"
          autoFocus
        />
        <div className="pp-dates">
          <label>
            Start date
            <input type="date" value={newTaskStart} onChange={(event) => setNewTaskStart(event.target.value)} />
          </label>
          <label>
            End date
            <input type="date" value={newTaskEnd} onChange={(event) => setNewTaskEnd(event.target.value)} />
          </label>
        </div>
        <div className="pp-actions">
          <button type="submit" className="pp-btn" disabled={!newTaskTitle.trim() || savingTask}>
            {savingTask ? "Saving…" : "Create main task"}
          </button>
          <button
            type="button"
            className="pp-btn is-quiet"
            onClick={() => {
              setCreateError(null);
              setAddingMainTask(false);
            }}
          >
            Cancel
          </button>
        </div>
        {createError && <p className="pp-error">{createError}</p>}
      </form>
    </div>
  ) : null;

  const header = (
    <div className="pp-toolbar">
      <div>
        <h2>
          Timeline<span className="pp-period">.</span>
        </h2>
        <p>{focus ? "Your whole plan stays in view." : "Every completed task moves the bar forward."}</p>
      </div>
      {view && view.total > 0 && (
        <div className={`pp-total ${toneClass(view.tone)}`}>
          <PlanSegments done={view.done} total={view.total} className="pp-small-segments" />
          {`${view.done}/${view.total} complete`}
        </div>
      )}
    </div>
  );

  if (plan.loading && !plan.data) {
    return (
      <section className="pp-panel" aria-label="Project timeline" aria-busy="true">
        {header}
        <div className="pp-skeleton">
          {[60, 48, 36].map((width, index) => (
            <Skeleton key={width} className="h-10 rounded-full bg-muted" style={{ width: `${width}%`, marginLeft: `${index * 8}%` }} />
          ))}
        </div>
      </section>
    );
  }

  if (!plan.data || !clock || !view) {
    return (
      <section className="pp-panel" aria-label="Project timeline">
        {header}
        <div className="pp-load-error" role="alert">
          {plan.error ?? "Couldn't load the timeline"}
          <button type="button" className="pp-btn" onClick={() => void plan.reload()}>Try again</button>
        </div>
      </section>
    );
  }

  const axis = planAxis(project, phases, clock);
  const width = chartWidth;
  const ticks = axisTicks(axis, width > 0 && width < NARROW_CHART ? 4 : 7);
  const statuses = new Map(view.phases.map((status) => [status.id, status]));
  const isPlaced = (bar: PlanPhase) =>
    Boolean(planDayKey(bar.planned_start, clock.timeZone) && planDayKey(bar.planned_end, clock.timeZone));
  const placed = phases.filter(isPlaced);
  const undated = phases.filter((bar) => !isPlaced(bar));
  const runwayLeft = Math.min(axis.todayPercent, axis.duePercent);
  const runwayRight = Math.max(axis.todayPercent, axis.duePercent);
  const selectedUndated = undated.find((bar) => bar.id === selectedPhaseId);

  function lane(bar: PlanPhase) {
    const status = statuses.get(bar.id)!;
    const left = axis.percent(planDayKey(bar.planned_start, clock!.timeZone)!);
    const right = axis.percent(planDayKey(bar.planned_end, clock!.timeZone)!);
    const pill = width > 0 ? placePill(width, left, right, bar.title) : null;
    const compact = pill?.compact ?? false;
    const expanded = selectedPhaseId === bar.id;
    const atEnd = pill ? pill.left + pill.width / 2 > width * 0.65 : left > 65;
    const maxCard = focus ? width : wideCard && expanded ? DRAFT_CARD_WIDTH : status.current || status.reason ? WIDE_CARD_WIDTH : CARD_WIDTH;
    const card = pill ? placeDetail(width, pill, maxCard) : null;
    const pillStyle: CSSProperties = pill
      ? { left: pill.left, width: pill.width }
      : { left: `${left}%`, width: `max(${right - left}%, 64px)` };
    // Text beside the pill hangs from its right end near the deadline, so it never runs off the chart.
    const hang: CSSProperties = pill
      ? atEnd ? { right: width - pill.left - pill.width } : { left: pill.left }
      : { left: `${left}%` };
    // A name wider than the whole chart (a phone, a very long name) ends in an ellipsis rather than
    // running off the page; the pill's label and the open card still say it in full.
    const labelStyle: CSSProperties = pill
      ? { ...hang, maxWidth: atEnd ? pill.left + pill.width : width - pill.left }
      : hang;
    const endLabel = status.endKey ? planDateLabel(status.endKey) : null;
    const cardStyle = (card
      ? { marginLeft: card.left, width: card.width, "--pp-connector": `${card.connector}px` }
      : { marginLeft: 8, marginRight: 8 }) as CSSProperties;
    const cardId = `pp-phase-card-${bar.id}`;

    return (
      <div
        key={bar.id}
        ref={(element) => {
          if (element) laneRefs.current.set(bar.id, element);
          else laneRefs.current.delete(bar.id);
        }}
        className={`pp-lane ${toneClass(status.tone)}${compact ? " is-compact" : ""}${expanded ? " is-expanded" : ""}`}
        onKeyDown={(event) => closeOnEscape(event, bar.id)}
      >
        {compact && (
          <span className="pp-phase-label" style={labelStyle} title={bar.title} aria-hidden="true">
            {bar.title}
          </span>
        )}
        <button
          type="button"
          ref={(element) => {
            if (element) pillRefs.current.set(bar.id, element);
            else pillRefs.current.delete(bar.id);
          }}
          className={`pp-phase${celebratePhaseId === bar.id ? " pp-just-done" : ""}`}
          style={pillStyle}
          aria-expanded={expanded}
          aria-controls={expanded ? cardId : undefined}
          aria-label={`${bar.title}, ${status.label}, ${status.done} of ${status.total} tasks complete${endLabel ? `, ends ${endLabel}` : ""}`}
          onClick={() => togglePill(bar.id)}
        >
          <span className="pp-phase-name">{bar.title}</span>
          <span className="pp-phase-count">{`${status.done}/${status.total}`}</span>
          {status.tone === "complete" ? <Check aria-hidden="true" /> : expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          <PlanSegments done={status.done} total={status.total} />
        </button>
        <span className="pp-phase-caption" style={hang} aria-hidden="true">
          {endLabel ? `${endLabel} · ${status.label}` : status.label}
        </span>
        {expanded && (
          <div
            id={cardId}
            role="region"
            aria-label={`${bar.title} details`}
            className={`pp-detail${focus ? " is-focus" : ""}${celebratePhaseId === bar.id ? " pp-just-done" : ""}`}
            style={cardStyle}
          >
            {renderDetail(status, actionsFor(bar))}
            {editingBarId === bar.id && datesForm}
            {status.tone !== "complete" && <ProjectAddStep projectId={projectId} phaseId={bar.id} phaseTitle={bar.title} empty={bar.subtasks.length === 0} onCreated={onDataChanged} />}
          </div>
        )}
      </div>
    );
  }

  return (
    <section className={`pp-panel pp-timeline${focus ? " is-focus" : ""}`} aria-label="Project timeline">
      {header}
      {deleteError && (
        <p className="pp-error" role="alert" style={{ padding: "12px 23px 0" }}>
          {deleteError}
        </p>
      )}
      {phases.length === 0 ? (
        addingMainTask ? (
          addForm
        ) : (
          <div className="pp-empty">
            <p>No main tasks yet.</p>
            <p>Add a main task to begin planning this project.</p>
            <button type="button" className="pp-btn" onClick={openAddForm}>
              <Plus aria-hidden="true" />
              Add main task
            </button>
          </div>
        )
      ) : (
        <>
          {placed.length > 0 && (
            <div className="pp-chart">
              <div className="pp-axis">
                {ticks.map((tick, index) => (
                  <span
                    key={`${tick.key}-${index}`}
                    className={`pp-tick${index === ticks.length - 1 ? " is-last" : ""}`}
                    style={{ left: `${tick.percent}%` }}
                  >
                    {tick.label}
                  </span>
                ))}
                <span
                  className="pp-today-label"
                  style={{ left: `${axis.todayPercent}%`, transform: axis.todayPercent > 80 ? "translateX(-100%)" : undefined }}
                >
                  TODAY
                </span>
                {axis.dueKey && axis.duePercent > 12 && (
                  <span className="pp-due-label" style={{ left: `${axis.duePercent}%` }}>
                    {`${planDateLabel(axis.dueKey).toUpperCase()} · DUE`}
                  </span>
                )}
              </div>
              <div className="pp-stage" ref={stageRef}>
                <div className={`pp-runway ${toneClass(view.tone)}`} style={{ left: `${runwayLeft}%`, width: `${runwayRight - runwayLeft}%` }} />
                {ticks.slice(1, -1).map((tick) => (
                  <i key={tick.key} className="pp-grid" style={{ left: `${tick.percent}%` }} />
                ))}
                <div className="pp-today" style={{ left: `${axis.todayPercent}%` }} />
                {axis.dueKey && <div className="pp-due-line" style={{ left: `${axis.duePercent}%` }} />}
                {placed.map(lane)}
              </div>
            </div>
          )}

          {undated.length > 0 && (
            <div className="pp-undated">
              <p>Not on the timeline yet: set dates to place these.</p>
              <div className="pp-chips">
                {undated.map((bar) => {
                  const status = statuses.get(bar.id)!;
                  return (
                    <span key={bar.id} className={`pp-chip ${toneClass(status.tone)}`} onKeyDown={(event) => closeOnEscape(event, bar.id)}>
                      <button
                        type="button"
                        ref={(element) => {
                          if (element) pillRefs.current.set(bar.id, element);
                          else pillRefs.current.delete(bar.id);
                        }}
                        aria-expanded={selectedPhaseId === bar.id}
                        aria-label={`${bar.title}, ${status.label}, ${status.done} of ${status.total} tasks complete`}
                        onClick={() => togglePill(bar.id)}
                      >
                        <i className="pp-dot" aria-hidden="true" />
                        {`${bar.title} · ${status.done}/${status.total}`}
                      </button>
                      <button type="button" onClick={() => startEditingBar(bar)} aria-label={`Set dates for main task "${bar.title}"`}>
                        <Pencil aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteMainTask(bar)}
                        disabled={deletingBarId !== null}
                        title="Delete main task"
                        aria-label={`Delete main task "${bar.title}"`}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
              </div>
              {selectedUndated && (
                <div
                  role="region"
                  aria-label={`${selectedUndated.title} details`}
                  className={`pp-detail is-flat ${toneClass(statuses.get(selectedUndated.id)!.tone)}${focus ? " is-focus" : ""}`}
                  onKeyDown={(event) => closeOnEscape(event, selectedUndated.id)}
                >
                  {renderDetail(statuses.get(selectedUndated.id)!, actionsFor(selectedUndated))}
                  {statuses.get(selectedUndated.id)!.tone !== "complete" && <ProjectAddStep key={selectedUndated.id} projectId={projectId} phaseId={selectedUndated.id} phaseTitle={selectedUndated.title} empty={selectedUndated.subtasks.length === 0} onCreated={onDataChanged} />}
                </div>
              )}
              {editingBarId && undated.some((bar) => bar.id === editingBarId) && datesForm}
            </div>
          )}

          <div className="pp-legend" aria-label="Status colours">
            {(["on_track", "attention", "action", "upcoming"] as const).map((tone) => (
              <span key={tone} className={toneClass(tone)}>
                <i className="pp-dot" aria-hidden="true" />
                {PLAN_TONE_LABEL[tone]}
              </span>
            ))}
            <span className={toneClass("complete")}>
              <Check aria-hidden="true" />
              Done
            </span>
          </div>

          {addForm ?? (
            <div className="pp-add">
              <button type="button" className="pp-btn" onClick={openAddForm}>
                <Plus aria-hidden="true" />
                Add main task
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
