import { describe, expect, it } from "vitest";
import {
  axisTicks,
  buildPlanPhases,
  deriveProjectPlan,
  dueLabel,
  estimateLabel,
  placeDetail,
  placePill,
  planAxis,
  planClock,
  planDayKey,
  type PlanPhase,
  type PlanTask,
  type PlanTaskRow,
} from "@/lib/project-plan";

const clock = { todayKey: "2026-10-22", timeZone: "America/New_York" };
const project = { status: "active" as const, start_date: "2026-10-19T00:00:00.000Z", deadline: "2027-04-19T00:00:00.000Z" };

let ids = 0;
function task(title: string, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id: extra.id ?? `t${++ids}`,
    title,
    status: "pending",
    priority: 3,
    deadline: null,
    planned_start: null,
    planned_end: null,
    estimated_minutes: null,
    description: null,
    source: "manual",
    source_ref: null,
    sort_order: 0,
    waiting_on: [],
    unblocks: [],
    subtasks: [],
    ...extra,
  };
}

const day = (key: string) => `${key}T00:00:00.000Z`;

/** The approved mockup's project, with real-shaped tasks: Outreach 2 of 3 done, the invitation due tomorrow. */
function marathon(sendDue = "2026-10-23", sendStatus: PlanTask["status"] = "pending"): PlanPhase[] {
  return [
    task("Outreach", {
      id: "outreach",
      planned_start: day("2026-10-19"),
      planned_end: day("2026-12-04"),
      subtasks: [
        task("Build the guest list", { status: "done" }),
        task("Write the invitation outline", { status: "done" }),
        task("Send invitation draft", {
          id: "send",
          deadline: day(sendDue),
          estimated_minutes: 10,
          source: "email",
          source_ref: "msg-123",
          status: sendStatus,
          unblocks: [],
        }),
      ],
    }),
    task("Planning", {
      id: "planning",
      planned_start: day("2026-10-19"),
      planned_end: day("2027-04-19"),
      subtasks: [task("Confirm the planning budget", { id: "budget", estimated_minutes: 15 }), task("Review the budget with the organizer")],
    }),
    task("Logistics", { id: "logistics", planned_start: day("2026-12-04"), planned_end: day("2027-01-19"), subtasks: [task("Confirm venue and catering")] }),
    task("Execution", { id: "execution", planned_start: day("2027-01-19"), planned_end: day("2027-03-05"), subtasks: [task("Prepare the event materials")] }),
    task("Follow-up", { id: "followup", planned_start: day("2027-03-05"), planned_end: day("2027-04-19"), subtasks: [task("Prepare participant follow-up")] }),
  ];
}

const phaseOf = (view: ReturnType<typeof deriveProjectPlan>, id: string) => view.phases.find((phase) => phase.id === id)!;

describe("deriveProjectPlan", () => {
  it("flags the phase with a task due tomorrow, and only that phase", () => {
    const view = deriveProjectPlan(project, marathon(), clock);

    expect(view.tone).toBe("attention");
    expect(view.label).toBe("Needs attention");
    expect(view.headline).toBe("Outreach needs attention");
    expect(view.reason).toBe("Send invitation draft is due tomorrow.");
    expect(view.health).toBe("at_risk");
    expect([view.done, view.total]).toEqual([2, 8]);

    const outreach = phaseOf(view, "outreach");
    expect([outreach.tone, outreach.done, outreach.total]).toEqual(["attention", 2, 3]);
    expect(outreach.next).toMatchObject({ taskId: "send", estimate: "About 10 min", emailMessageId: "msg-123" });
    expect(outreach.next?.due).toEqual({ key: "2026-10-23", days: 1, label: "Due tomorrow" });
    expect(outreach.finished).toEqual(["Build the guest list", "Write the invitation outline"]);

    // Planning's window opened on Oct 19, but it isn't the work at hand: blue, not green.
    for (const id of ["planning", "logistics", "execution", "followup"]) {
      expect(phaseOf(view, id)).toMatchObject({ tone: "upcoming", label: "Upcoming", current: false });
    }
    expect(view.next?.taskId).toBe("send");
  });

  it("turns red, and says so, once the task is overdue", () => {
    const phases = marathon("2026-10-21");
    phases[0].subtasks[2].unblocks = ["Organizer review"];
    const view = deriveProjectPlan(project, phases, clock);

    expect(view.tone).toBe("action");
    expect(view.health).toBe("behind");
    expect(view.reason).toBe("Send invitation draft is 1 day overdue; Organizer review is waiting on it.");
    expect(phaseOf(view, "outreach").next?.due?.label).toBe("1 day overdue");
  });

  it("clears the warning when the flagged task is done, and Planning becomes the work at hand", () => {
    const view = deriveProjectPlan(project, marathon("2026-10-23", "done"), clock);

    expect(view.tone).toBe("on_track");
    expect(view.reason).toBe("Next: Confirm the planning budget.");
    expect(phaseOf(view, "outreach")).toMatchObject({ tone: "complete", done: 3, total: 3 });
    expect(phaseOf(view, "planning")).toMatchObject({ tone: "on_track", label: "Ready to start", current: true });
    expect(phaseOf(view, "logistics").tone).toBe("upcoming");
    expect(view.next?.taskId).toBe("budget");
    expect([view.done, view.total]).toEqual([3, 8]);
  });

  it("keeps the warning when an unrelated task is done while the flagged one is still open", () => {
    const phases = marathon();
    phases[1].subtasks[0].status = "done";
    const view = deriveProjectPlan(project, phases, clock);

    expect(view.tone).toBe("attention");
    expect(view.reason).toBe("Send invitation draft is due tomorrow.");
    // Planning has work done, so it is under way too — green, its own status.
    expect(phaseOf(view, "planning")).toMatchObject({ tone: "on_track", label: "On track", current: true });
  });

  it("leads with the worst problem and counts the rest", () => {
    const phases = marathon();
    phases[2].subtasks[0].deadline = day("2026-10-20");
    const view = deriveProjectPlan(project, phases, clock);

    expect(view.tone).toBe("action");
    expect(view.headline).toBe("Logistics needs action");
    expect(view.reason).toBe("Confirm venue and catering is 2 days overdue.");
    expect(view.moreIssues).toBe(1);
    // A later phase with an overdue task is red in its own right, not blue.
    expect(phaseOf(view, "logistics").tone).toBe("action");
    expect(phaseOf(view, "outreach").tone).toBe("attention");
  });

  it("calls a phase red once its planned end has passed with work open", () => {
    const phases = marathon("2026-11-30");
    phases[0].planned_end = day("2026-10-20");
    const view = deriveProjectPlan(project, phases, clock);

    expect(phaseOf(view, "outreach")).toMatchObject({
      tone: "action",
      reason: "Outreach was planned to finish Oct 20, with 1 task still open.",
    });
  });

  it("keeps the old project rules: little time left with under 70% done", () => {
    const near = { ...project, deadline: day("2026-10-27") };
    const view = deriveProjectPlan(near, marathon("2026-11-30"), clock);
    expect(view.tone).toBe("attention");
    expect(view.headline).toBe("This project needs attention");
    expect(view.reason).toBe("The project is due in 5 days with 6% of the work done.");

    const late = deriveProjectPlan({ ...project, deadline: day("2026-10-21") }, marathon("2026-11-30"), clock);
    expect(late.tone).toBe("action");
    expect(late.reason).toBe("The project was due Oct 21, with 6 tasks still open.");
  });

  it("keeps the old pace rule, with its numbers", () => {
    const halfway = { ...project, start_date: day("2026-07-22"), deadline: day("2027-01-22") };
    const view = deriveProjectPlan(halfway, marathon("2026-11-30"), clock);
    expect(view.tone).toBe("attention");
    expect(view.reason).toBe("6% of the work is done and 50% of the time has passed.");
  });

  it("puts work waiting on something after work that can be done now", () => {
    const phases = marathon("2026-11-30");
    phases[0].subtasks[2].waiting_on = ["Venue hold"];
    phases[0].subtasks.push(task("Call the caterer", { id: "call", deadline: day("2026-12-01") }));
    const outreach = phaseOf(deriveProjectPlan(project, phases, clock), "outreach");
    expect(outreach.next?.taskId).toBe("call");
    expect(outreach.then?.taskId).toBe("send");
    expect(outreach.then?.waitingOn).toEqual(["Venue hold"]);
  });

  it("reads a future project as upcoming, every phase blue", () => {
    const later = { ...project, start_date: day("2026-10-26"), deadline: day("2026-11-20") };
    const phases = [
      task("Agenda", { id: "agenda", planned_start: day("2026-10-26"), planned_end: day("2026-11-02"), subtasks: [task("Confirm the training agenda")] }),
      task("Workshop", { id: "workshop", planned_start: day("2026-11-02"), planned_end: day("2026-11-20"), subtasks: [task("Run the workshop")] }),
    ];
    const view = deriveProjectPlan(later, phases, clock);
    expect(view.tone).toBe("upcoming");
    expect(view.reason).toBe("Agenda starts Oct 26.");
    expect(view.phases.map((phase) => phase.tone)).toEqual(["upcoming", "upcoming"]);
    expect(view.next?.starts).toBe("Starts Oct 26");
  });

  it("treats a phase with no sub-tasks as one task: the event template's bare phases", () => {
    const phases = [
      task("Outreach", { id: "o", planned_start: day("2026-10-19"), planned_end: day("2026-10-23") }),
      task("Logistics", { id: "l", planned_start: day("2026-10-23"), planned_end: day("2026-12-01") }),
    ];
    const view = deriveProjectPlan(project, phases, clock);
    expect(phaseOf(view, "o")).toMatchObject({ tone: "attention", done: 0, total: 1, reason: "Outreach is due tomorrow." });
    expect(phaseOf(view, "o").next?.taskId).toBe("o");
    expect(phaseOf(view, "o").finished).toEqual([]);
  });

  it("is honest about empty, finished and completed projects", () => {
    expect(deriveProjectPlan(project, [], clock)).toMatchObject({ tone: "upcoming", label: "No tasks yet", next: null, total: 0 });

    const allDone = marathon("2026-10-23", "done").map((phase) => ({
      ...phase,
      subtasks: phase.subtasks.map((sub) => ({ ...sub, status: "done" as const })),
    }));
    expect(deriveProjectPlan(project, allDone, clock)).toMatchObject({ tone: "complete", label: "All tasks done", next: null });
    // Closed by Arturo: no alarms left in it, and its unfinished phases say they were closed.
    const closed = deriveProjectPlan({ ...project, status: "completed" }, marathon("2026-10-20"), clock);
    expect(closed).toMatchObject({ tone: "complete", health: undefined, next: null });
    expect(closed.phases.map((phase) => [phase.tone, phase.label, phase.reason])).toEqual([
      ["complete", "Closed", null],
      ["complete", "Closed", null],
      ["complete", "Closed", null],
      ["complete", "Closed", null],
      ["complete", "Closed", null],
    ]);
  });

  it("never flags undated work, and makes up no estimate for it", () => {
    const phases = [task("Planning", { id: "p", subtasks: [task("Sketch the plan")] })];
    const view = deriveProjectPlan(project, phases, clock);
    expect(view.tone).toBe("on_track");
    expect(view.next).toMatchObject({ due: null, estimate: null, emailMessageId: null });
  });
});

describe("buildPlanPhases", () => {
  const row = (id: string, extra: Partial<PlanTaskRow> = {}): PlanTaskRow => ({
    id,
    project_id: "p1",
    parent_id: null,
    title: id,
    status: "pending",
    priority: 3,
    deadline: null,
    planned_start: null,
    planned_end: null,
    estimated_minutes: null,
    description: null,
    source: null,
    source_ref: null,
    sort_order: 0,
    ...extra,
  });

  it("nests work under its phase in plan order and turns pg's Dates into ISO text", () => {
    const plans = buildPlanPhases(
      [
        row("second", { sort_order: 1 }),
        row("first", { sort_order: 0, planned_start: new Date("2026-10-19T00:00:00Z") }),
        row("b", { parent_id: "first", sort_order: 1 }),
        row("a", { parent_id: "first", sort_order: 0 }),
        row("a1", { parent_id: "a" }),
        row("other", { project_id: "p2" }),
      ],
      []
    );
    const phases = plans.get("p1")!;
    expect(phases.map((phase) => phase.id)).toEqual(["first", "second"]);
    expect(phases[0].planned_start).toBe("2026-10-19T00:00:00.000Z");
    expect(phases[0].subtasks.map((sub) => sub.id)).toEqual(["a", "b"]);
    expect(phases[0].subtasks[0].subtasks[0].id).toBe("a1");
    expect(plans.get("p2")!.map((phase) => phase.id)).toEqual(["other"]);
  });

  it("names what each task waits on and what waits on it, unfinished work only", () => {
    const plans = buildPlanPhases(
      [row("phase"), row("send", { parent_id: "phase" }), row("review", { parent_id: "phase" }), row("call", { parent_id: "phase" }), row("filed", { parent_id: "phase", status: "done" })],
      [
        { task_id: "review", task_title: "Review", task_status: "pending", depends_on_id: "send", depends_on_title: "Send", depends_on_status: "pending" },
        { task_id: "call", task_title: "Call", task_status: "pending", depends_on_id: "send", depends_on_title: "Send", depends_on_status: "done" },
        // Already done: it waits on nothing, and nothing is held up for it.
        { task_id: "filed", task_title: "Filed", task_status: "done", depends_on_id: "send", depends_on_title: "Send", depends_on_status: "pending" },
      ]
    );
    const [send, review, call] = plans.get("p1")![0].subtasks;
    expect(send.unblocks).toEqual(["Review", "Call"]);
    expect(review.waiting_on).toEqual(["Send"]);
    expect(call.waiting_on).toEqual([]);
  });

  it("stops at a task that loops back to its own ancestor", () => {
    const plans = buildPlanPhases([row("phase"), row("a", { parent_id: "phase" }), row("phase-again", { id: "phase", parent_id: "a" })], []);
    expect(plans.get("p1")![0].subtasks[0].subtasks).toEqual([]);
  });
});

describe("timeline geometry", () => {
  it("runs the axis from the earliest start to the deadline", () => {
    const axis = planAxis(project, marathon(), clock);
    expect([axis.startKey, axis.endKey]).toEqual(["2026-10-19", "2027-04-19"]);
    expect(axis.percent("2026-10-19")).toBe(0);
    expect(axis.duePercent).toBe(100);
    expect(axis.todayPercent).toBeCloseTo((3 / 182) * 100);
    expect(axisTicks(axis, 4).map((tick) => tick.label)).toEqual(["Oct 19", "Dec 19", "Feb 17", "Apr 19"]);
  });

  it("stretches to today once the deadline has passed", () => {
    const axis = planAxis({ ...project, deadline: day("2026-10-21") }, [], clock);
    expect(axis.endKey).toBe("2026-10-22");
    expect(axis.todayPercent).toBe(100);
    expect(axis.duePercent).toBeLessThan(100);
  });

  it("moves a name above its pill whenever the pill can't show it whole, and keeps every pill inside the chart", () => {
    expect(placePill(850, 75.27, 100, "Follow-up")).toMatchObject({ compact: false });
    expect(placePill(360, 75.27, 100, "Follow-up")).toMatchObject({ compact: true });
    // Wide enough for "Follow-up", not for a long name: the name goes above rather than being cut off.
    expect(placePill(850, 75.27, 100, "Venue, catering and transport logistics")).toMatchObject({ compact: true });
    const tiny = placePill(400, 99, 100);
    expect(tiny.width).toBe(64);
    expect(tiny.left + tiny.width).toBe(400);
  });

  it("clamps Execution's card inside the chart with its connector on the pill", () => {
    // The reported bug: Execution's card was pushed to the far left. It starts under the pill as far as fits.
    const pill = placePill(850, 50.54, 75.27);
    const card = placeDetail(850, pill, 460);
    expect(card.left).toBe(850 - 460 - 8);
    expect(card.left + card.connector).toBeCloseTo(pill.left + 24);

    const outreach = placeDetail(850, placePill(850, 0, 25.27), 575);
    expect([outreach.left, outreach.connector]).toEqual([8, 16]);

    const end = placePill(850, 75.27, 100);
    const endCard = placeDetail(850, end, 460);
    expect(endCard.left + endCard.width).toBe(842);
    expect(endCard.left + endCard.connector).toBeGreaterThanOrEqual(end.left);
    expect(endCard.left + endCard.connector).toBeLessThanOrEqual(end.left + end.width);

    // A phone: the card takes the width there is, never wider.
    expect(placeDetail(320, placePill(320, 50, 75), 460)).toMatchObject({ left: 8, width: 304 });
  });
});

describe("plan labels", () => {
  it("says when things are due in words", () => {
    expect(dueLabel(-2, "2026-10-20")).toBe("2 days overdue");
    expect(dueLabel(0, "2026-10-22")).toBe("Due today");
    expect(dueLabel(1, "2026-10-23")).toBe("Due tomorrow");
    expect(dueLabel(8, "2026-10-30")).toBe("Due Oct 30");
  });

  it("reads estimates in minutes and hours, and has none to invent", () => {
    expect(estimateLabel(10)).toBe("About 10 min");
    expect(estimateLabel(90)).toBe("About 1 hr 30 min");
    expect(estimateLabel(120)).toBe("About 2 hr");
    expect(estimateLabel(null)).toBeNull();
    expect(estimateLabel(0)).toBeNull();
  });

  it("keeps a date-only value on its date in every zone, and reads a moment in the user's zone", () => {
    expect(planDayKey("2026-10-23T00:00:00.000Z", "America/Los_Angeles")).toBe("2026-10-23");
    expect(planDayKey("2026-10-23T02:00:00.000Z", "America/New_York")).toBe("2026-10-22");
    expect(planDayKey("not a date", "UTC")).toBeNull();
    expect(planDayKey(null, "UTC")).toBeNull();
  });

  it("finds today in the zone it is given", () => {
    expect(planClock(new Date("2026-10-23T02:00:00Z"), "America/New_York")).toEqual({ todayKey: "2026-10-22", timeZone: "America/New_York" });
  });
});
