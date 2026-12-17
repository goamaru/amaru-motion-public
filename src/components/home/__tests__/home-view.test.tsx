/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { takeCrmTodayRequest } from "@/components/crm/api";
import type { BriefingData, HomeFollowUp } from "@/lib/briefing";
import type { DraftSummary } from "@/lib/google-gmail";
import type { LaterItem } from "@/lib/home/attention";
import { noteChange, resetChanges, withoutHidden } from "@/lib/home/changes";
import type { DaySchedule, ScheduleItem } from "@/lib/home/day-schedule";
import type { Hold as SavedHold, Task as SavedTask } from "@/lib/types";
import { HomeView } from "../home-view";
import { HomeSide, resetSavedDraftsCache } from "../home-side";
import { DayScheduleStrip } from "../day-schedule-strip";

// Home sits inside the CRM provider in the app; here only the parts of it Home calls.
const crm = vi.hoisted(() => ({ open: vi.fn(), notify: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/components/crm/CrmProvider", async (original) => ({
  ...(await original<typeof import("@/components/crm/CrmProvider")>()),
  useCrm: () => crm,
}));

/* The task's edit box has its own tests, so it is stubbed here: what is checked is what Home hands it and what Home does
   once it saves or closes. It shows the task and how many tasks it was given. Close is the X or Escape, closing the box
   without a save. Save closes it first and then reports the save, as the real one does, and takes focus as it mounts, as
   the real one's title field does. */
type EditBoxProps = {
  task: SavedTask; open: boolean; onOpenChange(open: boolean): void; onSaved(): void; allTasks: SavedTask[];
};
vi.mock("@/components/edit-task-dialog", () => ({
  EditTaskDialog: ({ task, open, onOpenChange, onSaved, allTasks }: EditBoxProps) => open ? (
    <div data-testid="edit-box">
      <p>{task.title}</p>
      <p data-testid="task-count">{allTasks.length}</p>
      <button type="button" autoFocus onClick={() => { onOpenChange(false); onSaved(); }}>Save</button>
      <button type="button" onClick={() => onOpenChange(false)}>Close</button>
    </div>
  ) : null,
}));

type BriefingEvent = BriefingData["calendar"]["events"][number];
type Task = BriefingData["tasks"]["items"][number];
type Hold = BriefingData["holds"]["items"][number];

// Wednesday, October 21 in New York. Home first loads at 9:20 AM there, 40 minutes before planning.
const NOW = new Date("2026-10-21T13:20:00Z");
const iso = (clock: string) => `2026-10-21T${clock}:00-04:00`;

const planning: BriefingEvent = { id: "planning", time: "10:00 AM", title: "Planning meeting", startIso: iso("10:00"), endIso: iso("10:30"), attendees: ["Kevin Lin", "Sam Rivera"], declined: false };
const proposal: BriefingEvent = { id: "proposal", time: "1:00 PM", title: "Proposal work", startIso: iso("13:00"), endIso: iso("13:45"), attendees: [], declined: false };
const noMeetings = { calendar: { total: 0, events: [] } };
// KITT saves "due today" as midnight UTC.
const dueToday = (id: string, title: string): Task => ({ id, title, priority: 2, deadline: "2026-10-21T00:00:00.000Z", estimatedMinutes: null, status: "pending" });
const tasks = (...items: Task[]) => ({ tasks: { total: items.length, unscheduledCount: items.length, items } });
// Not for today, so it waits under "Waiting and later". A null deadline is a task with no date.
const dueOn = (id: string, title: string, day: string | null): Task => ({ id, title, priority: 2, deadline: day && `${day}T00:00:00.000Z`, estimatedMinutes: null, status: "pending" });
// 11:00 AM in New York today, an hour and forty minutes after Home first loads.
const eastgate: Hold = { id: "h1", prospectName: "Eastgate Workforce", expiresAt: "2026-10-21T15:00:00Z", status: "pending" };
// 11:00 AM two days on: well past the next 24 hours, so it waits.
const lakeside: Hold = { id: "h2", prospectName: "Lakeside University", expiresAt: "2026-10-23T15:00:00Z", status: "pending" };
const holds = (...items: Hold[]) => ({ holds: { pending: items.length, items } });
const followUps = (...items: HomeFollowUp[]) => ({ followUps: { counts: {}, items, older: 0 } });
// What the CRM says it holds in each list, whatever number of them Home draws as cards.
const crmCounts = (counts: Record<string, number>) => ({ followUps: { counts, items: [], older: 0 } });
// Dana wrote last, in an email thread: a reply, and Email can open the exact conversation.
const dana: HomeFollowUp = {
  id: "c1", title: "Spring pilot", reason: "They wrote last", due_on: "2026-10-20", bucket: "your_move",
  kind: "conversation", dueReason: "request", cameDueOn: "2026-10-19", wroteOn: "2026-10-19", youWroteOn: null,
  summary: "Dana needs pricing for 40 students", threadId: "t1", people: [{ id: "p1", name: "Dana Whitfield" }],
};
// A reminder to follow up that isn't an email conversation, so only the CRM can open it.
const marcus: HomeFollowUp = {
  id: "c2", title: "Proposal", reason: "No reply since the intro", due_on: "2026-10-18", bucket: "follow_up",
  kind: "conversation", dueReason: "nudge", cameDueOn: "2026-10-18", wroteOn: null, youWroteOn: null,
  summary: null, threadId: null, people: [{ id: "p2", name: "Marcus Bell" }],
};

function briefing(over: Partial<BriefingData> = {}): BriefingData {
  return {
    greeting: "Good morning",
    date: "Wednesday, October 21",
    timeZone: "America/New_York",
    todayKey: "2026-10-21",
    failed: [],
    calendar: { total: 2, events: [planning, proposal] },
    emails: { unread: 0, items: [] },
    tasks: { total: 0, unscheduledCount: 0, items: [] },
    holds: { pending: 0, items: [] },
    ...over,
  };
}

// A saved reply as /api/email/drafts lists it. Say only what a test changes.
const draft = (id: string, over: Partial<DraftSummary> = {}): DraftSummary => ({
  draftId: id, messageId: `m-${id}`, threadId: `th-${id}`, to: "Dana Whitfield <dana@example.test>",
  subject: "Spring pilot pricing", snippet: "Thanks for the outline", date: "Wed, 21 Oct 2026 08:30:00 -0400", ...over,
});

const answer = (body: unknown, ok = true) => ({ ok, json: async () => body }) as unknown as Response;
// A whole answer, status and all: the hold box reads a 404 as a hold that has gone.
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((r) => { resolve = r; });
  return { promise, resolve };
}
// Fake timers hold the clock; these let the fetch promises and React settle.
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
// Base UI moves focus into a box on an animation frame. The fake clock's frames count from the real time it was made,
// which is after the day these tests are set on, so the next one can be up to 32 ms away.
const frames = () => wait(50);
const land = (pending: ReturnType<typeof deferred>, body: unknown) =>
  act(async () => { pending.resolve(answer(body)); await vi.advanceTimersByTimeAsync(0); });
const refresh = () => act(() => { window.dispatchEvent(new Event("amaru:briefing-refresh")); });

const props = {
  onOpenTasks: vi.fn(), onOpenCalendar: vi.fn(), onOpenHolds: vi.fn(),
  onOpenCrm: vi.fn(), onOpenKitt: vi.fn(), onAskKitt: vi.fn(),
};
async function showHome() {
  const view = render(<HomeView {...props} />);
  await settle();
  return view;
}
/** Home on a briefing whose every answer is `over` laid on the empty day. */
function showWith(over: Partial<BriefingData>) {
  fetchMock.mockImplementation(async () => answer(briefing(over)));
  return showHome();
}
const kittBox = () => screen.getByRole("textbox", { name: "Tell KITT what you need to do" }) as HTMLInputElement;
const schedule = () => screen.getByRole("region", { name: "Today's schedule" });
const loading = () => screen.queryByRole("status", { name: "Loading your day" });

/** A hold as GET /api/holds/:id answers it, made from the briefing's line for it. Say only what a test changes. */
const savedHold = (hold: Hold, over: Partial<SavedHold> = {}): SavedHold => ({
  id: hold.id, prospect_name: hold.prospectName, prospect_email: "intake@example.test",
  proposed_times: [
    { start: "2026-10-26T14:00:00.000Z", end: "2026-10-26T14:30:00.000Z" },
    { start: "2026-10-27T15:00:00.000Z", end: "2026-10-27T15:30:00.000Z" },
  ],
  status: "pending", confirmed_time: null, google_event_ids: ["event-1", "event-2"], outreach_channel: "email",
  message_draft: null, expires_at: hold.expiresAt, created_at: "2026-10-20T12:00:00.000Z", updated_at: "2026-10-20T12:00:00.000Z",
  ...over,
});

/** A task as GET /api/tasks?flat=true lists it, made from the briefing's line for it. Say only what a test changes. */
const savedTask = ({ id, title }: Task, over: Partial<SavedTask> = {}): SavedTask => ({
  id, title, description: null, priority: 2, estimated_minutes: null, deadline: null, status: "pending", project: null,
  category: null, recurring_rule: null, source: "manual", source_ref: null, scheduled_start: null, scheduled_end: null,
  parent_id: null, sort_order: 0, google_event_id: null, completed_at: null, project_id: null, planned_start: null,
  planned_end: null, created_at: "2026-10-20T12:00:00.000Z", updated_at: "2026-10-20T12:00:00.000Z", ...over,
});

// Home asks five places: the briefing, Gmail for saved drafts, the tasks API when a card's task is saved, the task list
// when a task's box is open, and the holds API when a hold's box is open. Each has its own mock, so a test about one
// never has its calls, or its queued answers, taken by the others.
let fetchMock: Mock<(url: string) => Promise<Response>>;
let draftsMock: Mock<(url: string) => Promise<Response>>;
let tasksMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
// Answers the list a task's box looks its task up in: no tasks, until a test says which.
let taskListMock: Mock<(url: string) => Promise<Response>>;
// Answers the calendar check and the holds Home's cards name, and a confirm. Nothing reaches a real calendar.
let holdsMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
// Answers the CRM's buttons on a card (Done, Snooze and the rest), and their Undo.
let followUpsMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
// Answers what a card's Delete asks of Gmail. Nothing reaches a real mailbox.
let mailMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
// Answers Outbox, which Home asks for replies still waiting their minute when a card has an email. Replying on Home
// has its own tests (home-reply.test.tsx): here nothing waits.
let outboxMock: Mock<(url: string) => Promise<Response>>;
/** The newest email's words a card shows: none here, so the day's own calls are what `fetchMock` counts. */
let threadMock: Mock<(url: string) => Promise<Response>>;
/** The tasks the task list holds from here on, as the tasks API gives them. */
const taskList = (...items: Task[]) => taskListMock.mockImplementation(async () => reply(items.map((item) => savedTask(item))));
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const fn of [...Object.values(props), ...Object.values(crm)]) fn.mockReset();
  resetSavedDraftsCache();
  // What Home changed outlives the screen, so one test's changes would otherwise be the next test's.
  resetChanges();
  fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => answer(briefing()));
  draftsMock = vi.fn<(url: string) => Promise<Response>>(async () => answer([]));
  tasksMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => answer({}));
  taskListMock = vi.fn<(url: string) => Promise<Response>>(async () => reply([]));
  holdsMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
    if (url === "/api/holds/reconcile") return reply({ adopted: 0 });
    if (init?.method === "PATCH") return reply({ confirmation: { provider: "zoom", invited: true } });
    const known = [eastgate, lakeside].find((hold) => url === `/api/holds/${hold.id}`);
    return known ? reply(savedHold(known)) : reply({ error: "Hold not found" }, 404);
  });
  followUpsMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
    reply(url === "/api/crm/followups" ? { ok: true, undo_id: "undo-1" } : { ok: true }));
  mailMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply({ ok: true }));
  outboxMock = vi.fn<(url: string) => Promise<Response>>(async () => reply([]));
  threadMock = vi.fn<(url: string) => Promise<Response>>(async () => reply([]));
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url.startsWith("/api/email/drafts") ? draftsMock(url)
    : url === "/api/tasks?flat=true" ? taskListMock(url)
    : url.startsWith("/api/tasks/") ? tasksMock(url, init)
    : url.startsWith("/api/holds/") ? holdsMock(url, init)
    : url.startsWith("/api/crm/followups") ? followUpsMock(url, init)
    : url.startsWith("/api/email/outbox") ? outboxMock(url)
    : url === "/api/email/actions" ? mailMock(url, init)
    : url.startsWith("/api/email/thread/") ? threadMock(url)
    : fetchMock(url));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Home", () => {
  it("puts KITT above the schedule", async () => {
    await showHome();
    expect(fetchMock).toHaveBeenCalledWith("/api/briefing");
    const order = [
      screen.getByRole("heading", { level: 1, name: /^Your day/ }),
      screen.getByPlaceholderText("I need to follow up with…"),
      schedule(),
      screen.getByRole("heading", { level: 2, name: /^Needs your attention/ }),
    ];
    order.slice(1).forEach((next, i) => {
      expect(order[i].compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  it("hands what you type to KITT", async () => {
    await showHome();
    const box = kittBox();
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.change(box, { target: { value: "   " } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(props.onAskKitt).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: "Follow up with Dana tomorrow" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(props.onAskKitt).toHaveBeenCalledTimes(1);
    expect(props.onAskKitt).toHaveBeenCalledWith("Follow up with Dana tomorrow");
    expect(box.value).toBe("");
  });

  it("asks with the button too, never mid-word, and opens KITT", async () => {
    await showHome();
    fireEvent.change(kittBox(), { target: { value: "Call the venue" } });
    fireEvent.keyDown(kittBox(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(kittBox(), { key: "Enter", keyCode: 229 });
    expect(props.onAskKitt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ask KITT" }));
    expect(props.onAskKitt).toHaveBeenCalledWith("Call the venue");
    expect(kittBox().value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Open KITT" }));
    expect(props.onOpenKitt).toHaveBeenCalledTimes(1);
  });

  it("says when the calendar couldn't load", async () => {
    fetchMock.mockImplementation(async () => answer(briefing({ failed: ["calendar"], ...noMeetings })));
    await showHome();
    expect(within(schedule()).getByText("Couldn't load your calendar.")).toBeTruthy();
    expect(screen.queryByText("No meetings today.")).toBeNull();

    fireEvent.click(within(schedule()).getByRole("button", { name: "Try again" }));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps what loaded when a refresh fails", async () => {
    // Pacific, so the time can only come from the briefing's zone.
    fetchMock.mockImplementation(async () => answer(briefing({ timeZone: "America/Los_Angeles" })));
    await showHome();
    await wait(5 * 60_000);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    refresh();
    await settle();

    expect(screen.getByRole("heading", { level: 1, name: /^Your day/ })).toBeTruthy();
    expect(within(schedule()).getByText("Planning meeting")).toBeTruthy();
    expect(screen.getByText(/Couldn't refresh/).textContent).toBe("Couldn't refresh. Showing what loaded at 6:20 AM.");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/Couldn't refresh/)).toBeNull();
  });

  it("ships no sample labels", async () => {
    const { container } = await showHome();
    expect(container.textContent).not.toMatch(/Illustrative|Interactive example|Sample|Try an example/);
  });

  it("shows a skeleton, never an empty day, until the first answer", async () => {
    const first = deferred();
    fetchMock.mockImplementationOnce(() => first.promise);
    await showHome();
    expect(loading()?.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("region", { name: "Today's schedule" })).toBeNull();
    expect(screen.queryByText("No meetings today.")).toBeNull();
    expect(screen.queryByText("You're clear for now.")).toBeNull();
    // KITT doesn't wait for the briefing.
    expect(kittBox()).toBeTruthy();

    await land(first, briefing(noMeetings));
    expect(loading()).toBeNull();
    expect(within(schedule()).getByText("No meetings today.")).toBeTruthy();
  });

  it("offers Try again when Home can't load at all", async () => {
    fetchMock.mockResolvedValueOnce(answer({ error: "Unavailable" }, false));
    await showHome();
    const box = screen.getByRole("alert");
    expect(box.textContent).toContain("Couldn't load your day.");
    expect(screen.queryByRole("region", { name: "Today's schedule" })).toBeNull();

    const retry = deferred();
    fetchMock.mockImplementationOnce(() => retry.promise);
    fireEvent.click(within(box).getByRole("button", { name: "Try again" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(loading()).not.toBeNull();

    await land(retry, briefing());
    expect(within(schedule()).getByText("Planning meeting")).toBeTruthy();
  });

  it("counts a reply that doesn't say what failed as a failed load, not an empty day", async () => {
    const unknown: Partial<BriefingData> = briefing(noMeetings);
    delete unknown.failed;
    fetchMock.mockResolvedValueOnce(answer(unknown));
    await showHome();
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load your day.");
    expect(screen.queryByText("No meetings today.")).toBeNull();
    expect(screen.queryByText("You're clear for now.")).toBeNull();
  });

  it("dates the day and counts what needs attention", async () => {
    fetchMock.mockResolvedValueOnce(answer(briefing(tasks(dueToday("t1", "Send the proposal")))));
    await showHome();
    expect(screen.getByText("Wednesday, October 21")).toBeTruthy();
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();

    fetchMock.mockResolvedValueOnce(answer(briefing(tasks(dueToday("t1", "Send the proposal"), dueToday("t2", "Book the room")))));
    refresh();
    await settle();
    expect(screen.getByText("2 items need your attention.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "View calendar" }));
    expect(props.onOpenCalendar).toHaveBeenCalledTimes(1);
  });

  it("says you're clear only when every list loaded", async () => {
    await showHome();
    expect(screen.getByText("You're clear for now.")).toBeTruthy();

    fetchMock.mockResolvedValueOnce(answer(briefing({ failed: ["tasks"] })));
    refresh();
    await settle();
    expect(screen.queryByText("You're clear for now.")).toBeNull();
    expect(screen.queryByText(/needs? your attention\./)).toBeNull();
  });

  it("moves the schedule along every 30 seconds", async () => {
    vi.setSystemTime(new Date("2026-10-21T13:20:31Z")); // 39 min 29 s before planning
    await showHome();
    expect(within(schedule()).getByText("Up next · in 40 minutes")).toBeTruthy();
    // Prepare stays on Home: nothing else opens.
    fireEvent.click(within(schedule()).getByRole("button"));
    expect(props.onOpenCalendar).not.toHaveBeenCalled();

    await wait(30_000);
    expect(within(schedule()).getByText("Up next · in 39 minutes")).toBeTruthy();

    await wait(39 * 60_000); // 10:00:01, planning has begun
    expect(within(schedule()).getByText("Now · ends in 30 minutes")).toBeTruthy();
    fireEvent.click(within(schedule()).getByRole("button"));
    expect(props.onOpenCalendar).toHaveBeenCalledTimes(1);
  });

  it("never lets an older answer replace a newer one", async () => {
    const first = deferred();
    fetchMock.mockImplementationOnce(() => first.promise);
    render(<HomeView {...props} />);
    fetchMock.mockResolvedValueOnce(answer(briefing({ calendar: { total: 1, events: [{ ...planning, title: "Moved planning meeting" }] } })));
    refresh();
    await settle();
    expect(within(schedule()).getByText("Moved planning meeting")).toBeTruthy();

    await land(first, briefing());
    expect(within(schedule()).getByText("Moved planning meeting")).toBeTruthy();
  });

  // Home's own changes ask on the first; Fireflies asks on the second after it adds tasks, and Home has to hear that too.
  it.each(["amaru:home-refresh", "amaru:briefing-refresh"])("loads the day again on %s", async (name) => {
    await showHome();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => { window.dispatchEvent(new Event(name)); });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("Prepare", () => {
  const notes = () => screen.queryByRole("region", { name: "Meeting notes" });
  const prepare = () => within(schedule()).getByRole("button");
  /** The CRM's row for a briefing event: Google's id for it, and the instant it starts. */
  const crmRow = (id: string, event: BriefingEvent) => ({
    id, google_event_id: event.id, title: event.title, starts_at: new Date(event.startIso!).toISOString(),
    ends_at: new Date(event.endIso!).toISOString(), prep_summary: null, prep_at: null,
  });
  /** Home with a CRM that knows these meetings and writes these notes (by the CRM's meeting id). */
  function showWithCrm(meetings: ReturnType<typeof crmRow>[], summaries: Record<string, string>) {
    fetchMock.mockImplementation(async (url) => {
      if (url === "/api/crm/meetings") return answer(meetings);
      const id = url.match(/^\/api\/crm\/meetings\/([^/]+)\/prep$/)?.[1];
      if (id) return answer({ summary: summaries[id] });
      return answer(briefing());
    });
    return showHome();
  }

  it("opens the meeting's CRM notes directly under the schedule", async () => {
    await showWithCrm([crmRow("m1", planning)], { m1: "Kevin wants pricing" });
    expect(notes()).toBeNull();

    fireEvent.click(prepare());
    await settle();
    expect(within(notes()!).getByRole("heading", { level: 2, name: "Planning meeting" })).toBeTruthy();
    expect(within(notes()!).getByText("Kevin wants pricing")).toBeTruthy();
    // Under the schedule, above Needs your attention.
    expect(schedule().nextElementSibling).toBe(notes());
    const attention = screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
    expect(notes()!.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Preparing is not opening the calendar, and focus moves in.
    expect(props.onOpenCalendar).not.toHaveBeenCalled();
    expect(notes()!.contains(document.activeElement)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/crm/meetings/m1/prep");
  });

  it("closes with Escape or the close button, and focus goes back to Prepare", async () => {
    await showWithCrm([crmRow("m1", planning)], { m1: "Kevin wants pricing" });
    fireEvent.click(prepare());
    await settle();

    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(notes()).toBeNull();
    expect(document.activeElement).toBe(prepare());

    // Safari doesn't focus a button on click: focus goes back to Prepare even when it never had it.
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(prepare());
    await settle();
    fireEvent.click(within(notes()!).getByRole("button", { name: "Close meeting notes" }));
    expect(notes()).toBeNull();
    expect(document.activeElement).toBe(prepare());
    expect(props.onOpenCalendar).not.toHaveBeenCalled();
  });

  it("sends Open in Calendar, when the CRM has no notes, to Calendar", async () => {
    await showWithCrm([], {});
    fireEvent.click(prepare());
    await settle();
    expect(within(notes()!).getByText("Motion has no CRM notes for this meeting.")).toBeTruthy();

    fireEvent.click(within(notes()!).getByRole("button", { name: "Open in Calendar" }));
    expect(props.onOpenCalendar).toHaveBeenCalledTimes(1);
  });

  it("shows the next meeting's notes when Prepare is pressed for it", async () => {
    await showWithCrm([crmRow("m1", planning), crmRow("m2", proposal)], { m1: "Kevin wants pricing", m2: "Priya wants a quote" });
    fireEvent.click(prepare());
    await settle();
    expect(within(notes()!).getByText("Kevin wants pricing")).toBeTruthy();

    // Planning is over at 10:31, so the schedule moves on to Proposal work with its own Prepare.
    await wait(71 * 60_000);
    expect(within(schedule()).getByText("Proposal work")).toBeTruthy();
    expect(within(notes()!).getByText("Kevin wants pricing")).toBeTruthy();
    fireEvent.click(prepare());
    await settle();
    expect(within(notes()!).getByRole("heading", { name: "Proposal work" })).toBeTruthy();
    expect(within(notes()!).getByText("Priya wants a quote")).toBeTruthy();
    expect(within(notes()!).queryByText("Kevin wants pricing")).toBeNull();
  });
});

describe("Needs your attention", () => {
  const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
  const titles = () => screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
  const card = (title: string) => screen.getByRole("heading", { level: 3, name: title }).closest("article") as HTMLElement;
  const dueTasks = (count: number) => Array.from({ length: count }, (_, i) => dueToday(`t${i + 1}`, `Task ${i + 1}`));
  // People waiting on a reply, each in a thread of their own. They have no summary, so a card is a title and the reason it is there.
  const WAITING = ["Dana Whitfield", "Lena Ortiz", "Priya Shah", "Sam Rivera", "Kevin Lin", "Noor Haddad", "Ravi Menon", "Ines Alvarez"];
  const requests = (count: number): HomeFollowUp[] =>
    WAITING.slice(0, count).map((name, i) => ({ ...dana, id: `r${i + 1}`, summary: null, threadId: `th${i + 1}`, people: [{ id: `p${i + 1}`, name }] }));

  it("opens the exact email thread for a reply", async () => {
    await showWith(followUps(dana));
    const opened = vi.fn();
    window.addEventListener("motion:crm-email", opened);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Open in Email" }));
    } finally {
      window.removeEventListener("motion:crm-email", opened);
    }
    expect(opened).toHaveBeenCalledTimes(1);
    expect((opened.mock.calls[0][0] as CustomEvent).detail.threadId).toBe("t1");
    // The thread, not the CRM's list.
    expect(props.onOpenCrm).not.toHaveBeenCalled();
  });

  it("opens the person's record", async () => {
    await showWith(followUps(dana));
    fireEvent.click(screen.getByRole("button", { name: "Dana Whitfield" }));
    expect(crm.open).toHaveBeenCalledTimes(1);
    expect(crm.open).toHaveBeenCalledWith({ kind: "people", id: "p1" });
  });

  it("counts what it shows", async () => {
    await showWith({ ...followUps(dana), ...holds(eastgate), ...tasks(dueToday("t1", "Send the proposal")) });
    expect(screen.getByText("3 items need your attention.")).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(3);
    const heading = screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
    expect(within(heading).getByText("3")).toBeTruthy();
  });

  it("counts what it lists", async () => {
    await showWith({ ...followUps(...requests(8)), ...holds(eastgate) });
    // The sentence and the pill count all nine, whatever is drawn.
    expect(screen.getByText("9 items need your attention.")).toBeTruthy();
    const heading = screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
    expect(within(heading).getByText("9")).toBeTruthy();

    // Five emails and the hold are cards; the other three are behind the emails' toggle.
    expect(screen.getAllByRole("article")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more emails" }));
    expect(screen.getAllByRole("article")).toHaveLength(9);
  });

  it("says why each card is there", async () => {
    await showWith({ ...followUps(dana), ...holds(eastgate), ...tasks(dueToday("t1", "Send the proposal")) });
    const reply = card("Reply to Dana");
    expect(within(reply).getByText("They wrote on Mon, Oct 19.").className).toBe("home-why");
    // Under the email's summary, and the card has no other line of text.
    expect([...reply.querySelectorAll("p")].map((line) => line.textContent)).toEqual([
      "Dana needs pricing for 40 students",
      "They wrote on Mon, Oct 19.",
    ]);
    // A hold or a task already says why in its label and chip.
    expect(card("Hold for Eastgate Workforce").querySelector(".home-why")).toBeNull();
    expect(card("Send the proposal").querySelector(".home-why")).toBeNull();
  });

  it("shows five emails, then the rest on request", async () => {
    await showWith(followUps(...requests(8)));
    expect(titles()).toEqual(["Reply to Dana", "Reply to Lena", "Reply to Priya", "Reply to Sam", "Reply to Kevin"]);
    expect(screen.getAllByRole("article")).toHaveLength(5);
    const more = screen.getByRole("button", { name: "Show 3 more emails" });
    expect(more.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(more);
    expect(screen.getAllByRole("article")).toHaveLength(8);
    // The rest come in after the fifth, in the order the CRM gave them.
    expect(titles().slice(5)).toEqual(["Reply to Noor", "Reply to Ravi", "Reply to Ines"]);
    const fewer = screen.getByRole("button", { name: "Show fewer" });
    expect(fewer.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: "Show 3 more emails" })).toBeNull();

    fireEvent.click(fewer);
    expect(screen.getAllByRole("article")).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Show 3 more emails" }).getAttribute("aria-expanded")).toBe("false");
  });

  // The count sits in its own box, so the page's text has to carry the space; run together a screen reader says "attention3".
  it("keeps a space between the heading and its count", async () => {
    await showWith({ ...followUps(dana), ...holds(eastgate), ...tasks(dueToday("t1", "Send the proposal")) });
    const heading = screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
    expect(heading.textContent).toBe("Needs your attention 3");
  });

  it("draws a card as what it is, why, and what to do", async () => {
    await showWith(followUps(dana));
    const reply = card("Reply to Dana");
    expect(within(reply).getByText("Dana Whitfield · Spring pilot")).toBeTruthy();
    expect(within(reply).getByText("Waiting on you · 1 day")).toBeTruthy();
    expect(within(reply).getByText("Dana needs pricing for 40 students")).toBeTruthy();
    // Reply and the button first, with Snooze at the end of their row; then the CRM card's own second row (D37): the
    // ways to close it, Spam, Gmail's Move and Delete, and the person at the right.
    expect(within(reply).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Reply", "Open in Email", "Show email", "Snooze",
      "Replied elsewhere", "Done", "No action needed", "Not interested", "Spam", "Move", "Delete", "Dana Whitfield",
    ]);
    // The second row is the CRM card's, so phones lay it out as the CRM does.
    const second = reply.querySelector(".attention-resolve") as HTMLElement;
    expect(second.classList.contains("crm-card-row2")).toBe(true);
    expect(within(second).getAllByRole("button").map((button) => button.textContent)[0]).toBe("Replied elsewhere");
  });

  it("tags a card with how soon it is due", async () => {
    const overdue = { ...dueToday("t1", "Pay the venue"), deadline: "2026-10-19T00:00:00.000Z" };
    await showWith({ ...tasks(overdue, dueToday("t2", "Send the proposal")), ...holds(eastgate), ...followUps(marcus) });
    const tone = (text: string) => screen.getByText(text).getAttribute("data-tone");
    expect(tone("Overdue · 2 days")).toBe("urgent");
    expect(tone("Expires at 11:00 AM")).toBe("urgent");
    expect(tone("Due today")).toBe("due");
    expect(tone("Overdue · 3 days")).toBe("urgent");
  });

  it("leaves out what it has nothing to say about", async () => {
    await showWith({ ...tasks(dueToday("t1", "Send the proposal")), ...followUps({ ...marcus, cameDueOn: "soon" }) });
    // A task with no estimate has no detail; a reminder whose day can't be read has no chip.
    expect(card("Send the proposal").querySelector("p")).toBeNull();
    expect(card("Follow up with Marcus").querySelector("[data-tone]")).toBeNull();
    // A task has no person to open: its two buttons are all there is.
    expect(within(card("Send the proposal")).getAllByRole("button").map((button) => button.textContent)).toEqual(["Open task", "Mark done"]);
  });

  it("has no link for a person the CRM gave no name", async () => {
    await showWith(followUps({ ...marcus, people: [{ id: "p2", name: "  " }] }));
    // The card still opens; only the nameless link is left out, not left blank.
    const reminder = card("Follow up with Proposal");
    expect(within(reminder).getAllByRole("button").map((button) => button.textContent)).toEqual(["Open in CRM", "Snooze", "Done", "Not interested"]);
  });

  it("sends a card with no email thread to the person, and a hold or a task to its own box", async () => {
    const send = dueToday("t1", "Send the proposal");
    taskList(send);
    await showWith({ ...followUps(marcus), ...holds(eastgate), ...tasks(send) });
    expect(screen.queryByRole("button", { name: "Open in Email" })).toBeNull();

    // Marcus has no thread, so his card opens his record, not the CRM's list.
    fireEvent.click(within(card("Follow up with Marcus")).getByRole("button", { name: "Open in CRM" }));
    expect(crm.open).toHaveBeenCalledTimes(1);
    expect(crm.open).toHaveBeenCalledWith({ kind: "people", id: "p2" });
    expect(props.onOpenCrm).not.toHaveBeenCalled();
    // A hold opens over Home, not on the Holds screen. The box covers the other cards, so it is closed before the next.
    fireEvent.click(within(card("Hold for Eastgate Workforce")).getByRole("button", { name: "Review hold" }));
    await settle();
    expect(screen.getByRole("dialog", { name: "Hold for Eastgate Workforce" })).toBeTruthy();
    expect(props.onOpenHolds).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    // A task opens its own edit box over Home, not the screen that lists tasks.
    fireEvent.click(within(card("Send the proposal")).getByRole("button", { name: "Open task" }));
    await settle();
    expect(within(screen.getByTestId("edit-box")).getByText("Send the proposal")).toBeTruthy();
    expect(props.onOpenTasks).not.toHaveBeenCalled();
  });

  it("opens the CRM's list for a card with no thread and nobody to open", async () => {
    await showWith(followUps({ ...marcus, people: [] }));
    fireEvent.click(screen.getByRole("button", { name: "Open in CRM" }));
    expect(props.onOpenCrm).toHaveBeenCalledTimes(1);
    expect(crm.open).not.toHaveBeenCalled();
  });

  it("fills the button only on a reply or a hold, whatever it opens", async () => {
    // Priya's follow-up opens an email and Lena's reply opens the CRM: the fill follows the card's kind, not the button's words.
    const priya: HomeFollowUp = { ...marcus, id: "c3", threadId: "t3", people: [{ id: "p3", name: "Priya Shah" }] };
    const lena: HomeFollowUp = { ...dana, id: "c4", threadId: null, people: [{ id: "p4", name: "Lena Ortiz" }] };
    await showWith({ ...followUps(dana, lena, marcus, priya), ...holds(eastgate), ...tasks(dueToday("t1", "Send the proposal")) });
    // Follow-ups show one card until the rest are asked for.
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more follow-up" }));
    const filled = (title: string) => within(card(title)).getAllByRole("button")[0].classList.contains("home-btn-primary");

    expect(["Reply to Dana", "Reply to Lena", "Hold for Eastgate Workforce"].map(filled)).toEqual([true, true, true]);
    expect(["Follow up with Marcus", "Follow up with Priya", "Send the proposal"].map(filled)).toEqual([false, false, false]);
  });

  it("tells a screen reader which card each button belongs to", async () => {
    await showWith(tasks(dueToday("t1", "Send the proposal"), dueToday("t2", "Book the room")));
    const described = screen.getAllByRole("button", { name: "Open task" }).map((button) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent);
    expect(described).toEqual(["Send the proposal", "Book the room"]);
  });

  it("opens Tasks from the heading", async () => {
    await showHome();
    fireEvent.click(screen.getByRole("button", { name: "All tasks" }));
    expect(props.onOpenTasks).toHaveBeenCalledTimes(1);
    expect(props.onOpenCrm).not.toHaveBeenCalled();
  });

  // The cards are emails as well as tasks: All tasks used to be the heading's only way to the rest.
  it("opens the CRM on Today from the heading, for every email waiting on you", async () => {
    await showWith(followUps(dana));
    const asked = vi.fn();
    window.addEventListener("motion:crm-today", asked);
    try {
      fireEvent.click(screen.getByRole("button", { name: "All emails" }));
    } finally {
      window.removeEventListener("motion:crm-today", asked);
    }
    expect(props.onOpenCrm).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(props.onOpenTasks).not.toHaveBeenCalled();
    // The CRM takes the request once: it doesn't jump to Today again on its next visit.
    expect(takeCrmTodayRequest()).toBe(true);
    expect(takeCrmTodayRequest()).toBe(false);
  });

  it("shows five task cards, then the rest on request, ahead of what follows them", async () => {
    await showWith({ ...tasks(...dueTasks(7)), ...followUps(marcus) });
    // The model's order: tasks as the briefing gave them, then the follow-up. The two left out are the last two.
    expect(titles()).toEqual(["Task 1", "Task 2", "Task 3", "Task 4", "Task 5", "Follow up with Marcus"]);
    // All eight count, not only the six drawn.
    expect(screen.getByText("8 items need your attention.")).toBeTruthy();
    expect(within(screen.getByRole("heading", { level: 2, name: /^Needs your attention/ })).getByText("8")).toBeTruthy();

    // The toggle follows the tasks and comes before what follows them.
    const more = screen.getByRole("button", { name: "Show 2 more tasks" });
    expect(card("Task 5").compareDocumentPosition(more) & FOLLOWING).toBe(FOLLOWING);
    expect(more.compareDocumentPosition(card("Follow up with Marcus")) & FOLLOWING).toBe(FOLLOWING);

    // The other two come in where they belong, not at the end of the list.
    fireEvent.click(more);
    expect(titles()).toEqual(["Task 1", "Task 2", "Task 3", "Task 4", "Task 5", "Task 6", "Task 7", "Follow up with Marcus"]);
    expect(screen.getByRole("button", { name: "Show fewer" }).compareDocumentPosition(card("Follow up with Marcus")) & FOLLOWING).toBe(FOLLOWING);
  });

  it("says one more task, and has no toggle when all of them fit", async () => {
    await showWith(tasks(...dueTasks(6)));
    expect(screen.getAllByRole("article")).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Show 1 more task" })).toBeTruthy();

    fetchMock.mockImplementation(async () => answer(briefing(tasks(...dueTasks(5)))));
    refresh();
    await settle();
    expect(screen.getAllByRole("article")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /^Show / })).toBeNull();
  });

  it("says which lists couldn't load", async () => {
    await showWith({ failed: ["holds", "crm"] });
    expect(screen.getByText("Couldn't load holds and CRM reminders.")).toBeTruthy();
    // With part of the lists missing, an empty one doesn't mean nothing needs you.
    expect(screen.queryByText("Nothing needs you right now.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing");
  });

  it("names each failed list in the same order, and only the lists it draws on", async () => {
    await showWith({ failed: ["email", "crm", "calendar", "tasks", "holds"] });
    expect(screen.getByText("Couldn't load tasks, holds and CRM reminders.")).toBeTruthy();

    fetchMock.mockImplementation(async () => answer(briefing({ failed: ["tasks"] })));
    refresh();
    await settle();
    expect(screen.getByText("Couldn't load tasks.")).toBeTruthy();

    // The calendar and email have their own places to say so.
    fetchMock.mockImplementation(async () => answer(briefing({ failed: ["calendar", "email"], ...noMeetings })));
    refresh();
    await settle();
    expect(screen.queryByText(/Couldn't load (tasks|holds|CRM)/)).toBeNull();
    expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
  });

  it("keeps the cards that did load, with what didn't load under them", async () => {
    await showWith({ ...followUps(dana), failed: ["tasks"] });
    const note = screen.getByText("Couldn't load tasks.");
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(card("Reply to Dana").compareDocumentPosition(note) & FOLLOWING).toBe(FOLLOWING);
  });

  it("says when nothing needs you", async () => {
    await showHome();
    expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
    expect(screen.getByText("New replies and due tasks will show up here.")).toBeTruthy();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    // Nothing to count: no zero beside the heading.
    const heading = screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
    expect(heading.textContent).toBe("Needs your attention");
  });
});

describe("Mark done", () => {
  const send = dueToday("t1", "Send the proposal");
  const book = dueToday("t2", "Book the room");
  const cardOf = (title: string) => screen.getByRole("heading", { level: 3, name: title }).closest("article") as HTMLElement;
  const markDone = (title: string) => fireEvent.click(within(cardOf(title)).getByRole("button", { name: "Mark done" }));
  /** Every answer from here on: the day once these are the tasks still open. */
  const dayWith = (...open: Task[]) => fetchMock.mockImplementation(async () => answer(briefing(tasks(...open))));
  /** The Undo the toast offers. */
  const undo = () => crm.notify.mock.calls[0][1] as { label: string; run(): Promise<void> };
  const saved = (url: string, status: string) =>
    expect(tasksMock).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: "PATCH", body: JSON.stringify({ status }) }));
  // The task rail reloads when it hears this.
  const tasksUpdated = vi.fn();
  // Which of the two refresh events went out, in order. KITT reloads its briefing on the second, and can speak then.
  const refreshEvents = ["amaru:home-refresh", "amaru:briefing-refresh"];
  const heard: string[] = [];
  const hear = (event: Event) => heard.push(event.type);
  beforeEach(() => {
    tasksUpdated.mockReset();
    window.addEventListener("amaru:tasks-updated", tasksUpdated);
    heard.length = 0;
    for (const name of refreshEvents) window.addEventListener(name, hear);
  });
  afterEach(() => {
    window.removeEventListener("amaru:tasks-updated", tasksUpdated);
    for (const name of refreshEvents) window.removeEventListener(name, hear);
  });

  it("marks a task done and asks for a fresh day", async () => {
    await showWith(tasks(send, book));
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing");
    expect(screen.getByText("2 items need your attention.")).toBeTruthy();

    // The day built after the change is on its way; the card goes without waiting for it.
    const fresh = deferred();
    fetchMock.mockImplementationOnce(() => fresh.promise);
    markDone("Send the proposal");
    await settle();

    expect(tasksMock).toHaveBeenCalledTimes(1);
    saved("/api/tasks/t1", "done");
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
    expect(screen.queryByText("Send the proposal")).toBeNull();
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
    expect(within(screen.getByRole("heading", { level: 2, name: /^Needs your attention/ })).getByText("1")).toBeTruthy();
    expect(crm.notify).toHaveBeenCalledTimes(1);
    expect(crm.notify).toHaveBeenCalledWith('Marked "Send the proposal" done.', { label: "Undo", run: expect.any(Function) });
    expect(tasksUpdated).toHaveBeenCalledTimes(1);

    await land(fresh, briefing(tasks(book)));
    expect(screen.queryByText("Send the proposal")).toBeNull();
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
  });

  // KITT reloads on the briefing's event, and with its voice on says its line whenever that changes: each click could
  // make it talk.
  it("asks for the day after it through Home's own event, never the briefing's that KITT hears", async () => {
    await showWith(tasks(send, book));
    dayWith(book);
    markDone("Send the proposal");
    await settle();
    expect(heard).toEqual(["amaru:home-refresh"]);

    dayWith(send, book);
    await act(async () => { await undo().run(); });
    await settle();
    expect(heard).toEqual(["amaru:home-refresh", "amaru:home-refresh"]);
  });

  it("doesn't bring a done task back from an older answer", async () => {
    await showWith(tasks(send, book));
    // A refresh asked for before anything was done is still on its way.
    const older = deferred();
    fetchMock.mockImplementationOnce(() => older.promise);
    refresh();
    await settle();

    dayWith(book);
    markDone("Send the proposal");
    await settle();
    expect(screen.queryByText("Send the proposal")).toBeNull();

    // It lands with the task still open on it.
    await land(older, briefing(tasks(send, book)));
    expect(screen.queryByText("Send the proposal")).toBeNull();
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();

    // Leave Home and come back: the server may still hold its copy of the day, so the first ask is for a new one.
    cleanup();
    fetchMock.mockClear();
    await showHome();
    expect(fetchMock.mock.calls[0]).toEqual(["/api/briefing?fresh=1"]);
    expect(screen.queryByText("Send the proposal")).toBeNull();
  });

  // An answer asked for before the change is built before it, and nothing says it won't be the one that lands.
  it("keeps a card hidden when an answer asked for before the change lands after it", async () => {
    await showWith(tasks(send, book));
    const older = deferred();
    fetchMock.mockImplementationOnce(() => older.promise);
    refresh();
    await settle();

    // A change with no new ask yet, as when a box has saved and not reloaded.
    act(() => noteChange("task-t2"));
    expect(screen.queryByText("Book the room")).toBeNull();

    await land(older, briefing(tasks(send, book)));
    expect(screen.queryByText("Book the room")).toBeNull();
    expect(screen.getByText("Send the proposal")).toBeTruthy();
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
  });

  // The second ask is the one Home draws from; the first is dropped when it lands. Unhiding the card then would show the
  // old day with the card back, and the clock's next tick redraws it.
  it("doesn't unhide a card on an answer it drops", async () => {
    await showWith(tasks(send, book));
    const first = deferred();
    const second = deferred();
    fetchMock.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    markDone("Send the proposal");
    await settle();
    refresh();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await land(first, briefing(tasks(send, book)));
    await wait(30_000);
    expect(screen.queryByText("Send the proposal")).toBeNull();

    await land(second, briefing(tasks(book)));
    expect(screen.queryByText("Send the proposal")).toBeNull();
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
  });

  it("keeps the card gone when the fresh day can't be loaded, and asks for a fresh one again on Try again", async () => {
    await showWith(tasks(send, book));
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    markDone("Send the proposal");
    await settle();

    expect(screen.getByText(/Couldn't refresh/)).toBeTruthy();
    expect(screen.queryByText("Send the proposal")).toBeNull();

    dayWith(book);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
    expect(screen.queryByText(/Couldn't refresh/)).toBeNull();
    expect(screen.queryByText("Send the proposal")).toBeNull();
  });

  it("asks for the plain day again once 20 seconds have passed", async () => {
    await showWith(tasks(send, book));
    dayWith(book);
    markDone("Send the proposal");
    await settle();

    await wait(10_000);
    refresh();
    await settle();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");

    // The server keeps its copy for 15 seconds, so by now none can have the task.
    await wait(10_001);
    refresh();
    await settle();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing");
  });

  it.each([
    ["an error from the server", () => tasksMock.mockResolvedValueOnce(answer({ error: "Task not found" }, false))],
    ["a lost connection", () => tasksMock.mockRejectedValueOnce(new TypeError("Failed to fetch"))],
  ])("says when Mark done didn't work, after %s", async (_, fail) => {
    await showWith(tasks(send, book));
    fail();
    markDone("Send the proposal");
    await settle();

    // The card stays, with the line under its buttons, and the button is free to try again.
    expect(within(cardOf("Send the proposal")).getByRole("alert").textContent).toBe("Couldn't mark it done.");
    expect(within(cardOf("Send the proposal")).getByRole("button", { name: "Mark done" })).toHaveProperty("disabled", false);
    expect(screen.getByText("2 items need your attention.")).toBeTruthy();
    // Nothing was done, so nothing is announced, reloaded or hidden.
    expect(crm.notify).not.toHaveBeenCalled();
    expect(tasksUpdated).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    dayWith(book);
    markDone("Send the proposal");
    await settle();
    expect(screen.queryByText("Couldn't mark it done.")).toBeNull();
    expect(crm.notify).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Send the proposal")).toBeNull();
  });

  it("undoes Mark done", async () => {
    // Scheduled, not pending: Undo puts the task back as it was, not as every open task starts.
    const scheduled = { ...send, status: "scheduled" };
    await showWith(tasks(scheduled, book));
    dayWith(book);
    markDone("Send the proposal");
    await settle();
    expect(screen.queryByText("Send the proposal")).toBeNull();
    expect(tasksUpdated).toHaveBeenCalledTimes(1);

    dayWith(scheduled, book);
    await act(async () => { await undo().run(); });
    await settle();

    expect(tasksMock).toHaveBeenCalledTimes(2);
    saved("/api/tasks/t1", "scheduled");
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
    expect(cardOf("Send the proposal")).toBeTruthy();
    expect(screen.getByText("2 items need your attention.")).toBeTruthy();
    expect(tasksUpdated).toHaveBeenCalledTimes(2);
  });

  it("brings the card back at once on Undo, without waiting for the day after it", async () => {
    await showWith(tasks(send, book));
    // The day after Mark done is still on its way when Undo is pressed, so the screen has the card's task on it still.
    const afterDone = deferred();
    fetchMock.mockImplementationOnce(() => afterDone.promise);
    markDone("Send the proposal");
    await settle();
    expect(screen.queryByText("Send the proposal")).toBeNull();

    const afterUndo = deferred();
    fetchMock.mockImplementationOnce(() => afterUndo.promise);
    await act(async () => { await undo().run(); });
    expect(cardOf("Send the proposal")).toBeTruthy();
    expect(screen.getByText("2 items need your attention.")).toBeTruthy();

    // Mark done's own answer is older than Undo's ask by now. It is dropped, though it lands first.
    await land(afterDone, briefing(tasks(book)));
    expect(cardOf("Send the proposal")).toBeTruthy();
    await land(afterUndo, briefing(tasks(send, book)));
    expect(cardOf("Send the proposal")).toBeTruthy();
    expect(screen.getByText("2 items need your attention.")).toBeTruthy();
  });

  // An email's card, and a recap's, has the CRM's own buttons (D37): a press here does what it does on Today's card.
  describe("on an email or a meeting recap", () => {
    /** What the CRM was asked, in order: the path and the body it was sent. */
    const asked = () => followUpsMock.mock.calls.map(([url, init]) => [url, init?.body && JSON.parse(String(init.body))]);
    /** What Gmail was asked to do with a conversation, in order. */
    const mailed = () => mailMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action);
    const dayWithout = (...rows: HomeFollowUp[]) => fetchMock.mockImplementation(async () => answer(briefing(followUps(...rows))));
    const press = (title: string, name: string) => fireEvent.click(within(cardOf(title)).getByRole("button", { name }));
    /** The Undo the CRM's notice offers: its first action, or its only one. */
    const undoOf = (call = 0) => [crm.notify.mock.calls[call][1]].flat()[0] as { label: string; run(): Promise<void> };

    it("closes the email as the CRM's Done does, and the card goes at once", async () => {
      await showWith(followUps(dana, marcus));
      const fresh = deferred();
      fetchMock.mockImplementationOnce(() => fresh.promise);
      press("Reply to Dana", "Done");
      await settle();

      expect(asked()).toEqual([["/api/crm/followups", { kind: "conversation", id: "c1", action: "done" }]]);
      expect(screen.queryByText("Reply to Dana")).toBeNull();
      expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
      expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
      // The CRM's own notice, as its card gives it.
      expect(crm.notify).toHaveBeenCalledTimes(1);
      expect(crm.notify).toHaveBeenCalledWith("Done. It comes back if they write again.", [{ label: "Undo", run: expect.any(Function) }]);
      // The CRM's own lists reload; the task rail has nothing to reload.
      expect(crm.invalidate).toHaveBeenCalledTimes(1);
      expect(tasksMock).not.toHaveBeenCalled();
      expect(heard).toEqual(["amaru:home-refresh"]);

      await land(fresh, briefing(followUps(marcus)));
      expect(screen.queryByText("Reply to Dana")).toBeNull();
    });

    it("closes a meeting recap as a recap, and says only that it's done", async () => {
      const recap: HomeFollowUp = { ...marcus, id: "m1", kind: "meeting", reason: "Suggested meeting recap", people: [{ id: "p3", name: "Sam Ortiz" }] };
      await showWith(followUps(recap));
      dayWithout();
      press("Follow up with Sam", "Done");
      await settle();

      expect(asked()).toEqual([["/api/crm/followups", { kind: "meeting", id: "m1", action: "handled" }]]);
      expect(crm.notify).toHaveBeenCalledWith("Done.", [{ label: "Undo", run: expect.any(Function) }]);
      expect(screen.queryByText("Follow up with Sam")).toBeNull();
    });

    it("undoes it through the CRM's own receipt, and the card comes back", async () => {
      await showWith(followUps(dana, marcus));
      dayWithout(marcus);
      press("Reply to Dana", "Done");
      await settle();
      expect(screen.queryByText("Reply to Dana")).toBeNull();

      dayWithout(dana, marcus);
      await act(async () => { await undoOf().run(); });
      await settle();

      expect(asked()[1]).toEqual(["/api/crm/followups/undo-1/undo", {}]);
      expect(cardOf("Reply to Dana")).toBeTruthy();
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();
      expect(crm.invalidate).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
    });

    it("says when Undo didn't work, in the CRM's words, and leaves it done", async () => {
      await showWith(followUps(dana, marcus));
      dayWithout(marcus);
      press("Reply to Dana", "Done");
      await settle();

      const changed = "This follow-up changed since that action. Review the current record instead.";
      followUpsMock.mockResolvedValueOnce(reply({ error: changed }, 409));
      await expect(act(async () => { await undoOf().run(); })).rejects.toThrow(changed);
      expect(screen.queryByText("Reply to Dana")).toBeNull();
    });

    it("keeps the card, and says why under its buttons, when the CRM refuses", async () => {
      await showWith(followUps(dana, marcus));
      followUpsMock.mockResolvedValueOnce(reply({ error: "Follow-up not found." }, 404));
      press("Reply to Dana", "Done");
      await settle();

      expect(within(cardOf("Reply to Dana")).getByRole("alert").textContent).toBe("Follow-up not found.");
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();
      expect(crm.notify).not.toHaveBeenCalled();
      expect(crm.invalidate).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // The buttons work again, and a new press clears the line.
      expect(within(cardOf("Reply to Dana")).getByRole("button", { name: "Done" })).toHaveProperty("disabled", false);
      dayWithout(marcus);
      press("Reply to Dana", "Done");
      await settle();
      expect(screen.queryByText("Reply to Dana")).toBeNull();
    });

    it("keeps the card when the connection is lost", async () => {
      await showWith(followUps(dana, marcus));
      followUpsMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      press("Reply to Dana", "No action needed");
      await settle();

      expect(within(cardOf("Reply to Dana")).getByRole("alert")).toBeTruthy();
      expect(crm.notify).not.toHaveBeenCalled();
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();
    });

    it("says no action is needed, and the card goes", async () => {
      await showWith(followUps(dana, marcus));
      dayWithout(marcus);
      press("Reply to Dana", "No action needed");
      await settle();

      expect(asked()).toEqual([["/api/crm/followups", { kind: "conversation", id: "c1", action: "no_action" }]]);
      expect(crm.notify).toHaveBeenCalledWith("No more reminders for this email. Dana stays in your CRM.", [{ label: "Undo", run: expect.any(Function) }]);
      expect(screen.queryByText("Reply to Dana")).toBeNull();
    });

    it("snoozes it from Home", async () => {
      await showWith(followUps(dana, marcus));
      dayWithout(marcus);
      press("Reply to Dana", "Snooze");
      const box = screen.getByRole("dialog", { name: "Snooze follow-up" });
      fireEvent.click(within(box).getByRole("button", { name: "Next week" }));
      fireEvent.click(within(box).getByRole("button", { name: "Snooze" }));
      await settle();

      // A week on from October 21, the day these tests are set on.
      expect(asked()).toEqual([["/api/crm/followups", { kind: "conversation", id: "c1", action: "snooze", until: "2026-10-28" }]]);
      expect(crm.notify).toHaveBeenCalledWith("Follow-up snoozed.", [{ label: "Undo", run: expect.any(Function) }]);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText("Reply to Dana")).toBeNull();
    });

    it("deletes it: Gmail's Trash first, then the CRM's Done, and Undo brings both back", async () => {
      await showWith(followUps(dana, marcus));
      dayWithout(marcus);
      press("Reply to Dana", "Delete");
      await settle();

      expect(mailed()).toEqual(["trash"]);
      expect(asked()).toEqual([["/api/crm/followups", { kind: "conversation", id: "c1", action: "done" }]]);
      expect(crm.notify).toHaveBeenCalledWith("Deleted. You won't be reminded about this conversation again.", { label: "Undo", run: expect.any(Function) });
      expect(screen.queryByText("Reply to Dana")).toBeNull();

      dayWithout(dana, marcus);
      await act(async () => { await undoOf().run(); });
      await settle();
      expect(mailed()).toEqual(["trash", "untrash"]);
      expect(asked()[1]).toEqual(["/api/crm/followups/undo-1/undo", {}]);
      expect(cardOf("Reply to Dana")).toBeTruthy();
    });

    it("keeps the card when Gmail took the email but the CRM didn't close it", async () => {
      await showWith(followUps(dana, marcus));
      followUpsMock.mockResolvedValueOnce(reply({ error: "The CRM is busy." }, 503));
      press("Reply to Dana", "Delete");
      await settle();

      expect(mailed()).toEqual(["trash"]);
      expect(crm.notify).toHaveBeenCalledWith(
        "The email is in Trash, but the card couldn't be marked done. The CRM is busy.",
        { label: "Undo", run: expect.any(Function) },
      );
      // The item is still open, so Home wasn't told it changed.
      expect(cardOf("Reply to Dana")).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(heard).toEqual([]);
    });

    it("undoes it from the notice on the Home that was opened since", async () => {
      await showWith(followUps(dana, marcus));
      dayWithout(marcus);
      press("Reply to Dana", "Done");
      await settle();

      cleanup();
      await showHome();
      expect(screen.queryByText("Reply to Dana")).toBeNull();

      dayWithout(dana, marcus);
      await act(async () => { await undoOf().run(); });
      await settle();

      expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
      expect(cardOf("Reply to Dana")).toBeTruthy();
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();
    });
  });

  it("says when Undo didn't work, and leaves the task done", async () => {
    await showWith(tasks(send, book));
    dayWith(book);
    markDone("Send the proposal");
    await settle();
    const asked = fetchMock.mock.calls.length;

    tasksMock.mockResolvedValueOnce(answer({ error: "Task not found" }, false));
    await expect(act(async () => { await undo().run(); })).rejects.toThrow("Couldn't undo. Open the task to check it.");
    // A lost connection is the same failure to the person pressing Undo.
    tasksMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(act(async () => { await undo().run(); })).rejects.toThrow("Couldn't undo. Open the task to check it.");

    expect(screen.queryByText("Send the proposal")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(asked);
    expect(tasksUpdated).toHaveBeenCalledTimes(1);
  });

  // The hold box and the task box will note their changes the same way, so the card has to go from wherever it is noted.
  it("draws again, without the card, when a change is noted from elsewhere", async () => {
    await showWith({ ...tasks(send, book), ...holds(lakeside) });
    expect(screen.getByText("Hold for Lakeside University")).toBeTruthy();

    act(() => { noteChange("task-t2"); noteChange("hold-h2"); });

    expect(screen.queryByText("Book the room")).toBeNull();
    // Waiting and later is as much a list of cards as the attention list.
    expect(screen.queryByText("Hold for Lakeside University")).toBeNull();
    expect(screen.queryByText("Waiting and later")).toBeNull();
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
  });

  // Home isn't kept when you leave it: every visit mounts a new one. The toast and a save that is still out belong to
  // the Home that drew the card, so what they do has to reach whichever Home is on screen.
  describe("when Home is left and opened again", () => {
    it("undoes Mark done from the toast on the Home that was opened since", async () => {
      const scheduled = { ...send, status: "scheduled" };
      await showWith(tasks(scheduled, book));
      dayWith(book);
      markDone("Send the proposal");
      await settle();

      cleanup();
      await showHome();
      expect(screen.queryByText("Send the proposal")).toBeNull();
      expect(screen.getByText("1 item needs your attention.")).toBeTruthy();

      dayWith(scheduled, book);
      await act(async () => { await undo().run(); });
      await settle();

      saved("/api/tasks/t1", "scheduled");
      expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
      expect(cardOf("Send the proposal")).toBeTruthy();
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();
    });

    it("doesn't bring a done task back when the save was still out as Home was opened again", async () => {
      const venue = dueToday("t3", "Pay the venue");
      await showWith(tasks(send, book));
      const save = deferred();
      tasksMock.mockImplementationOnce(() => save.promise);
      markDone("Send the proposal");
      await settle();

      // The new Home's first day is built before the save lands, so it still has the task.
      cleanup();
      await showHome();
      expect(screen.getByText("Send the proposal")).toBeTruthy();

      // The save lands: the card goes, and the Home on screen asks for the day after it, which has something new on it.
      dayWith(book, venue);
      await land(save, {});
      expect(screen.queryByText("Send the proposal")).toBeNull();
      expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
      expect(cardOf("Pay the venue")).toBeTruthy();

      // The clock's next tick draws Home again, and the card must not come back with it.
      await wait(30_000);
      expect(screen.queryByText("Send the proposal")).toBeNull();
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();
    });

    // What the Home that has gone asked for is for a screen nobody sees. It must not tell the next one that the
    // change it hid has been answered.
    it("doesn't let a Home that has gone settle what is hidden", async () => {
      await showWith(tasks(send, book));
      const fresh = deferred();
      fetchMock.mockImplementationOnce(() => fresh.promise);
      markDone("Send the proposal");
      await settle();
      cleanup();

      await land(fresh, briefing(tasks(book)));

      expect(withoutHidden([{ key: "task-t1" }])).toEqual([]);
    });
  });

  // Marking a task done takes its card, and the button just pressed, off the page: focus drops to the page unless it
  // is put somewhere. It goes to the card that takes the place, else the one above, else the heading.
  describe("keyboard focus", () => {
    const three = [send, book, dueToday("t3", "Pay the venue")];
    const attentionHeading = () => screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
    const markDoneButton = (title: string) => within(cardOf(title)).getByRole("button", { name: /^Mark(ing)? done/ });
    /** A card's first button: the one focus goes to. */
    const opener = (title: string) => within(cardOf(title)).getAllByRole("button")[0];
    /** Presses a card's Mark done the way the keyboard does, with focus on the button. */
    function press(title: string) {
      const button = markDoneButton(title);
      button.focus();
      fireEvent.click(button);
      return button;
    }

    it("goes to the card that takes its place", async () => {
      await showWith(tasks(...three));
      dayWith(send, three[2]);
      press("Book the room");
      await settle();

      expect(screen.queryByText("Book the room")).toBeNull();
      expect(document.activeElement).toBe(opener("Pay the venue"));
    });

    it("goes to the card above when it was the last one", async () => {
      await showWith(tasks(...three));
      dayWith(send, book);
      press("Pay the venue");
      await settle();

      expect(screen.queryByText("Pay the venue")).toBeNull();
      expect(document.activeElement).toBe(opener("Book the room"));
    });

    it("goes to the heading when no card is left", async () => {
      await showWith(tasks(send));
      dayWith();
      press("Send the proposal");
      await settle();

      expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
      expect(document.activeElement).toBe(attentionHeading());
      // A heading takes focus from script only if it says so.
      expect(attentionHeading().getAttribute("tabindex")).toBe("-1");
    });

    // Safari doesn't give a button focus when it is clicked, so there may be none to lose; it still goes to the next card.
    it("goes to the next card whether or not the click gave the button focus", async () => {
      await showWith(tasks(...three));
      dayWith(send, three[2]);
      fireEvent.click(markDoneButton("Book the room"));
      await settle();

      expect(document.activeElement).toBe(opener("Pay the venue"));
    });

    // The card that takes the place may be one that was behind Show more.
    it("goes to the card that slides in from behind Show more", async () => {
      const many = Array.from({ length: 7 }, (_, i) => dueToday(`t${i + 1}`, `Task ${i + 1}`));
      await showWith(tasks(...many));
      dayWith(...many.filter((task) => task.id !== "t5"));
      press("Task 5");
      await settle();

      expect(screen.queryByText("Task 5")).toBeNull();
      expect(document.activeElement).toBe(opener("Task 6"));
    });

    it("stays on Mark done while the save is out, and when it fails", async () => {
      await showWith(tasks(send, book));
      const save = deferred();
      tasksMock.mockImplementationOnce(() => save.promise);
      const button = press("Send the proposal");
      await settle();

      // Saving: dimmed for a screen reader, but not disabled, so focus can stay on it and be given back to it.
      expect(button.textContent).toBe("Marking done…");
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(document.activeElement).toBe(button);
      opener("Send the proposal").focus();
      button.focus();
      expect(document.activeElement).toBe(button);

      await act(async () => { save.resolve(answer({ error: "Task not found" }, false)); await vi.advanceTimersByTimeAsync(0); });
      expect(within(cardOf("Send the proposal")).getByRole("alert").textContent).toBe("Couldn't mark it done.");
      expect(document.activeElement).toBe(button);
      expect(button.hasAttribute("aria-disabled")).toBe(false);
    });

    // Someone who has moved on while the save was out keeps what they moved to.
    it("leaves focus where the user moved to while the save was on its way", async () => {
      await showWith(tasks(send, book));
      const save = deferred();
      tasksMock.mockImplementationOnce(() => save.promise);
      dayWith(book);
      press("Send the proposal");
      await settle();

      kittBox().focus();
      await land(save, {});

      expect(screen.queryByText("Send the proposal")).toBeNull();
      expect(document.activeElement).toBe(kittBox());
    });
  });
});

// Review hold, on a card or on a hold's row in Waiting and later, opens that hold in a box over Home, with the Holds
// screen's own times and buttons. Confirming or releasing it takes its card away at once and asks for the day after.
describe("Review hold", () => {
  const cardOf = (title: string) => screen.getByRole("heading", { level: 3, name: title }).closest("article") as HTMLElement;
  const reviewHold = () => within(cardOf("Hold for Eastgate Workforce")).getByRole("button", { name: "Review hold" });
  const attentionHeading = () => screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
  const holdRequests = () => holdsMock.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${url}`);
  /** Every briefing from here on: the day once the hold has been decided, so it isn't on it. */
  const dayAfter = () => fetchMock.mockImplementation(async () => answer(briefing()));
  /** Opens Eastgate's box from its card, and lets the hold load and focus move in. */
  async function openEastgate() {
    fireEvent.click(reviewHold());
    await settle();
    await frames();
    return screen.getByRole("dialog", { name: "Hold for Eastgate Workforce" });
  }
  const confirmFirst = (box: HTMLElement) => {
    fireEvent.click(within(box).getAllByRole("radio")[0]);
    fireEvent.click(within(box).getByRole("button", { name: "Confirm selected time" }));
  };
  const release = (box: HTMLElement) => fireEvent.click(within(box).getByRole("button", { name: "Release all holds" }));

  it("opens the hold over Home", async () => {
    await showWith(holds(eastgate));
    const box = await openEastgate();
    expect(within(box).getAllByRole("radio")).toHaveLength(2);
    // Home stays where it is underneath, hidden from screen readers while the box is open; the Holds screen isn't opened.
    expect(screen.getByRole("heading", { level: 1, name: /^Your day/, hidden: true })).toBeTruthy();
    expect(props.onOpenHolds).not.toHaveBeenCalled();
    expect(holdRequests()).toEqual(["POST /api/holds/reconcile", "GET /api/holds/h1"]);
  });

  it("opens the same box from a hold's row in Waiting and later, and gives focus back to the row", async () => {
    await showWith(holds(lakeside));
    fireEvent.click(screen.getByText("Waiting and later").closest("summary") as HTMLElement);
    const row = screen.getByRole("button", { name: /^Hold for Lakeside University/ });
    fireEvent.click(row);
    await settle();
    await frames();
    expect(screen.getByRole("dialog", { name: "Hold for Lakeside University" })).toBeTruthy();
    expect(holdRequests()).toEqual(["POST /api/holds/reconcile", "GET /api/holds/h2"]);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("opens the Holds screen from the box", async () => {
    holdsMock.mockImplementation(async (url) => (url === "/api/holds/reconcile" ? reply({}) : reply({ error: "Hold not found" }, 404)));
    await showWith(holds(eastgate));
    fireEvent.click(reviewHold());
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open Holds" }));
    expect(props.onOpenHolds).toHaveBeenCalledTimes(1);
  });

  it("takes the card away at once when the hold is confirmed, and asks for the day after it", async () => {
    await showWith(holds(eastgate));
    const fresh = deferred();
    fetchMock.mockImplementationOnce(() => fresh.promise);
    const box = await openEastgate();
    fireEvent.click(within(box).getAllByRole("radio")[1]);
    fireEvent.click(within(box).getByRole("button", { name: "Confirm selected time" }));
    await settle();

    expect(holdsMock).toHaveBeenLastCalledWith("/api/holds/h1", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ status: "confirmed", confirmed_time: "2026-10-27T15:00:00.000Z" }),
    }));
    expect(crm.notify).toHaveBeenCalledWith("Invite sent to intake@example.test with a Zoom link. The other holds are released.");
    expect(screen.queryByRole("dialog")).toBeNull();
    // Gone before the day after the change has come back.
    expect(screen.queryByText("Hold for Eastgate Workforce")).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");

    await land(fresh, briefing());
    expect(screen.queryByText("Hold for Eastgate Workforce")).toBeNull();
  });

  describe("focus as the box closes", () => {
    it("goes back to Review hold when nothing changed, even when the click didn't focus it", async () => {
      await showWith(holds(eastgate));
      // Safari doesn't focus a button on click, so something else has focus as the box opens. Base UI would give it back to that.
      kittBox().focus();
      const opener = reviewHold();
      await openEastgate();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Hold for Eastgate Workforce" }));

      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    // A change hides the card while the box is still closing; the button that opened the box goes with it.
    it.each([["confirming", confirmFirst], ["releasing", release]])("goes to the heading once %s has taken the card away", async (_case, decide) => {
      await showWith(holds(eastgate));
      const box = await openEastgate();
      dayAfter();
      decide(box);
      await settle();

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText("Hold for Eastgate Workforce")).toBeNull();
      expect(document.activeElement).toBe(attentionHeading());
    });

    // Closed while the confirm was out, the box let Review hold open the same hold again, and a second Confirm or Release
    // go out beside the first. It stays until the answer is in, and then goes as any confirm's box does.
    it("keeps the box open while a confirm is on its way, so the hold can't be decided twice", async () => {
      const later = deferred();
      holdsMock.mockImplementation(async (url, init) =>
        init?.method === "PATCH" ? later.promise : reply(url === "/api/holds/reconcile" ? {} : savedHold(eastgate)));
      await showWith(holds(eastgate));
      const box = await openEastgate();
      dayAfter();
      confirmFirst(box);
      await settle();

      fireEvent.keyDown(document.activeElement ?? box, { key: "Escape" });
      await settle();
      expect(screen.getByRole("dialog", { name: "Hold for Eastgate Workforce" })).toBe(box);
      expect(within(box).queryByRole("button", { name: "Close" })).toBeNull();
      expect(holdRequests().filter((request) => request.startsWith("PATCH"))).toHaveLength(1);

      await act(async () => {
        later.resolve(reply({ confirmation: { provider: "zoom", invited: true } }));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText("Hold for Eastgate Workforce")).toBeNull();
      expect(document.activeElement).toBe(attentionHeading());
    });
  });
});

// Open task, on a card or on a task's row in Waiting and later, opens that task's own edit box over Home. A save asks for
// the day after it, but the card stays until that day says otherwise: a save can change a task and leave its card.
describe("Open task", () => {
  const send = dueToday("t1", "Send the proposal");
  const book = dueToday("t2", "Book the room");
  const cardOf = (title: string) => screen.getByRole("heading", { level: 3, name: title }).closest("article") as HTMLElement;
  const openTask = () => within(cardOf("Send the proposal")).getByRole("button", { name: "Open task" });
  const editBox = () => screen.getByTestId("edit-box");
  const save = () => fireEvent.click(within(editBox()).getByRole("button", { name: "Save" }));
  /** Opens Send the proposal's box from its card, and lets the task list load and focus move in. */
  async function openSend() {
    fireEvent.click(openTask());
    await settle();
    await frames();
    return editBox();
  }
  // The Home on screen and its projects reload when they hear this. KITT doesn't.
  const refreshed = vi.fn();
  beforeEach(() => {
    refreshed.mockReset();
    window.addEventListener("amaru:home-refresh", refreshed);
  });
  afterEach(() => window.removeEventListener("amaru:home-refresh", refreshed));

  it("opens the task over Home", async () => {
    taskList(send, book);
    await showWith(tasks(send, book));
    const box = await openSend();

    expect(within(box).getByText("Send the proposal")).toBeTruthy();
    // The edit box picks blockers from every task, so it is handed the whole list and not only this task.
    expect(within(box).getByTestId("task-count").textContent).toBe("2");
    // Home stays where it is underneath, and the Tasks screen isn't opened.
    expect(screen.getByRole("heading", { level: 1, name: /^Your day/, hidden: true })).toBeTruthy();
    expect(props.onOpenTasks).not.toHaveBeenCalled();
    expect(taskListMock).toHaveBeenCalledTimes(1);
    expect(taskListMock).toHaveBeenCalledWith("/api/tasks?flat=true");
  });

  it("opens the same box from a task's row in Waiting and later, and gives focus back to the row", async () => {
    const plan = dueOn("t1", "Plan the fall workshops", "2026-10-26");
    taskList(plan);
    await showWith(tasks(plan));
    fireEvent.click(screen.getByText("Waiting and later").closest("summary") as HTMLElement);
    const row = screen.getByRole("button", { name: /^Plan the fall workshops/ });
    fireEvent.click(row);
    await settle();
    await frames();
    expect(within(editBox()).getByText("Plan the fall workshops")).toBeTruthy();
    expect(props.onOpenTasks).not.toHaveBeenCalled();

    fireEvent.click(within(editBox()).getByRole("button", { name: "Close" }));
    await settle();
    expect(screen.queryByTestId("edit-box")).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("opens the Tasks screen from the box that says the task is gone", async () => {
    // Home's day still has the task; the list the box asks for doesn't.
    await showWith(tasks(send));
    fireEvent.click(openTask());
    await settle();
    const box = screen.getByRole("dialog", { name: "That task isn't in your list any more." });

    fireEvent.click(within(box).getByRole("button", { name: "All tasks" }));
    expect(props.onOpenTasks).toHaveBeenCalledTimes(1);
  });

  describe("a save", () => {
    it("asks for the day after it, and keeps the card until that day drops the task", async () => {
      taskList(send, book);
      await showWith(tasks(send, book));
      await openSend();
      const fresh = deferred();
      fetchMock.mockImplementationOnce(() => fresh.promise);
      save();
      await settle();

      expect(screen.queryByTestId("edit-box")).toBeNull();
      expect(refreshed).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenLastCalledWith("/api/briefing?fresh=1");
      // A save can change a task and leave its card, so the card isn't taken away before the day after the save says so.
      expect(cardOf("Send the proposal")).toBeTruthy();
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();

      await land(fresh, briefing(tasks(book)));
      expect(screen.queryByText("Send the proposal")).toBeNull();
      expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
    });

    it("shows the task as the day after the save has it, when the save changed it and left its card", async () => {
      taskList(send, book);
      await showWith(tasks(send, book));
      await openSend();
      const fresh = deferred();
      fetchMock.mockImplementationOnce(() => fresh.promise);
      save();
      await settle();
      expect(cardOf("Send the proposal")).toBeTruthy();

      await land(fresh, briefing(tasks({ ...send, title: "Send the revised proposal" }, book)));
      expect(screen.queryByText("Send the proposal")).toBeNull();
      expect(cardOf("Send the revised proposal")).toBeTruthy();
      expect(screen.getByText("2 items need your attention.")).toBeTruthy();
    });
  });

  // The focus inside the box goes with it. Home puts focus back on Open task, or on the task's row, before the box goes,
  // so it doesn't fall to the page, or go to whatever had it before the box opened.
  describe("focus as the box closes", () => {
    it("goes back to Open task when nothing was saved, even when the click didn't focus it", async () => {
      taskList(send);
      await showWith(tasks(send));
      // Safari doesn't focus a button on click, so something else has focus as the box opens.
      kittBox().focus();
      const opener = openTask();
      await openSend();

      fireEvent.click(within(editBox()).getByRole("button", { name: "Close" }));
      await settle();
      expect(screen.queryByTestId("edit-box")).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    // The small box is Base UI's own, which would give focus back to what had it before the box opened.
    it("goes back to Open task from the box that says the task is gone, even when the click didn't focus it", async () => {
      await showWith(tasks(send));
      kittBox().focus();
      const opener = openTask();
      fireEvent.click(opener);
      await settle();
      await frames();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "That task isn't in your list any more." }));

      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    it("stays on Open task after a save, since the card stays", async () => {
      taskList(send, book);
      await showWith(tasks(send, book));
      kittBox().focus();
      const opener = openTask();
      await openSend();
      const fresh = deferred();
      fetchMock.mockImplementationOnce(() => fresh.promise);
      save();
      await settle();
      expect(screen.queryByTestId("edit-box")).toBeNull();
      expect(document.activeElement).toBe(opener);

      // The day after the save still has the task: the card, its button and focus are as they were.
      await land(fresh, briefing(tasks(send, book)));
      expect(document.activeElement).toBe(opener);
    });
  });
});

describe("The side column", () => {
  const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
  // One saved draft is a button that ends in "Not sent"; See all drafts is a button too, but no draft.
  const rows = () => screen.queryAllByRole("button", { name: /Not sent$/ });
  const savedDrafts = (...drafts: DraftSummary[]) => draftsMock.mockImplementation(async () => answer(drafts));
  /** The requests Home makes of Email while `action` runs: `motion:crm-email` events' details. */
  function emailRequests(action: () => void): Array<Record<string, unknown>> {
    const asked: Array<Record<string, unknown>> = [];
    const listen = (event: Event) => asked.push((event as CustomEvent).detail);
    window.addEventListener("motion:crm-email", listen);
    try {
      action();
    } finally {
      window.removeEventListener("motion:crm-email", listen);
    }
    return asked;
  }

  it("follows the attention list", async () => {
    await showHome();
    const side = screen.getByRole("complementary", { name: "Other work" });
    const heading = screen.getByRole("heading", { level: 2, name: /^Needs your attention/ });
    expect(heading.compareDocumentPosition(side) & FOLLOWING).toBe(FOLLOWING);
    expect(within(side).getByRole("heading", { level: 2, name: "Saved drafts" })).toBeTruthy();
    expect(within(side).getByText("Emails you started but haven't sent.")).toBeTruthy();
  });

  describe("Saved drafts", () => {
    it("shows the three newest drafts and opens one", async () => {
      // Gmail's order is no help, and two dates are in other zones: the newest is the latest moment, not the latest-looking text.
      savedDrafts(
        draft("old", { subject: "Venue contract", date: "Mon, 19 Oct 2026 10:00:00 -0400" }),
        draft("la", { subject: "Evening session", date: "Tue, 20 Oct 2026 23:30:00 -0700" }), // 06:30 UTC on the 21st
        draft("london", { subject: "Morning call", date: "Wed, 21 Oct 2026 04:00:00 +0000" }), // 04:00 UTC on the 21st
        draft("ny", { subject: "Pricing question", date: "Tue, 20 Oct 2026 09:00:00 -0400" }),
      );
      await showHome();
      expect(rows()).toHaveLength(3);
      ["Evening session", "Morning call", "Pricing question"].forEach((subject, i) => {
        expect(within(rows()[i]).getByText(subject)).toBeTruthy();
      });
      expect(screen.queryByText("Venue contract")).toBeNull();
      expect(screen.getByRole("button", { name: "See all drafts" })).toBeTruthy();

      // The draft itself, not its thread: Email opens a thread instead if it is handed one.
      const asked = emailRequests(() => fireEvent.click(rows()[0]));
      expect(asked).toEqual([{ draftId: "la", requestId: expect.any(String) }]);
    });

    it("reads To, the subject and Not sent", async () => {
      savedDrafts(draft("a", { to: "Dana Whitfield <dana@example.test>", subject: "Spring pilot pricing" }));
      await showHome();
      const [row] = rows();
      expect(within(row).getByText("To Dana Whitfield")).toBeTruthy();
      expect(within(row).getByText("Spring pilot pricing")).toBeTruthy();
      expect(within(row).getByText("Not sent")).toBeTruthy();
      expect(screen.queryByText("No saved drafts.")).toBeNull();
    });

    it("names who a draft is to: the first recipient's name, first name first, else their address", async () => {
      savedDrafts(
        draft("a", { to: '"Whitfield, Dana" <dana@example.test>, Sam Rivera <sam@example.test>' }),
        draft("b", { to: "Priya Shah <priya@example.test>, lena@example.test" }),
        draft("c", { to: "lena@example.test" }),
      );
      await showHome();
      // Only the first recipient of each: not Sam, and not the address after Priya.
      expect(rows().map((row) => within(row).getByText(/^To /).textContent)).toEqual([
        "To Dana Whitfield",
        "To Priya Shah",
        "To lena@example.test",
      ]);
    });

    it("reads an unquoted Last, First recipient first name first", async () => {
      savedDrafts(draft("a", { to: "Ortega, Lena <lena@example.test>" }));
      await showHome();
      expect(within(rows()[0]).getByText(/^To /).textContent).toBe("To Lena Ortega");
    });

    it("leaves out what a draft doesn't have", async () => {
      savedDrafts(draft("a", { to: "", subject: "   " }));
      await showHome();
      const [row] = rows();
      expect(within(row).getByText("(no subject)")).toBeTruthy();
      // No recipient yet: no bare "To" left hanging.
      expect(within(row).queryByText(/^To( |$)/)).toBeNull();
    });

    it("puts a draft with no readable date last", async () => {
      savedDrafts(
        draft("none", { subject: "No date at all", date: "" }),
        draft("junk", { subject: "Garbled date", date: "sometime soon" }),
        draft("real", { subject: "Dated draft", date: "Tue, 20 Oct 2026 09:00:00 -0400" }),
      );
      await showHome();
      expect(within(rows()[0]).getByText("Dated draft")).toBeTruthy();
      expect(rows()).toHaveLength(3);
    });

    it("offers all drafts only when more than three are saved", async () => {
      savedDrafts(draft("a"), draft("b"), draft("c"));
      await showHome();
      expect(rows()).toHaveLength(3);
      expect(screen.queryByRole("button", { name: "See all drafts" })).toBeNull();

      cleanup();
      resetSavedDraftsCache();
      savedDrafts(draft("a"), draft("b"), draft("c"), draft("d"));
      await showHome();
      expect(screen.getByRole("button", { name: "See all drafts" })).toBeTruthy();
    });

    it("opens Email on its Drafts folder from See all drafts, and opens nothing in it", async () => {
      savedDrafts(draft("a"), draft("b"), draft("c"), draft("d"));
      await showHome();
      // The folder alone: a draft, thread or message id would make Email open that instead of listing them.
      // The request itself brings Email to the front, so Home has no tab callback for it.
      const asked = emailRequests(() => fireEvent.click(screen.getByRole("button", { name: "See all drafts" })));
      expect(asked).toEqual([{ folder: "drafts", requestId: expect.any(String) }]);
    });

    it("asks Gmail for five drafts, not all of them", async () => {
      await showHome();
      expect(draftsMock).toHaveBeenCalledTimes(1);
      expect(draftsMock).toHaveBeenCalledWith("/api/email/drafts?limit=5");
    });

    it("says when there are no saved drafts", async () => {
      await showHome();
      expect(screen.getByText("No saved drafts.")).toBeTruthy();
      expect(screen.queryByText("Couldn't load drafts.")).toBeNull();
      expect(screen.queryByRole("button", { name: "See all drafts" })).toBeNull();
    });

    it("says when drafts couldn't load", async () => {
      draftsMock.mockResolvedValue(answer({ error: "Gmail is down" }, false));
      await showHome();
      expect(screen.getByText("Couldn't load drafts.")).toBeTruthy();
      expect(screen.queryByText("No saved drafts.")).toBeNull();
      // The rest of Home still works, and says nothing about drafts.
      expect(screen.getByRole("heading", { level: 2, name: /^Needs your attention/ })).toBeTruthy();
      expect(within(schedule()).getByText("Planning meeting")).toBeTruthy();
      expect(screen.queryByText(/Couldn't load (your|holds|tasks)/)).toBeNull();
    });

    // Gmail is asked when Home opens and again when the side column does if that failed, so a failure has to last.
    it.each([
      ["a reply that isn't a list", () => draftsMock.mockResolvedValue(answer({ drafts: [] }))],
      ["an error status, whatever its body", () => draftsMock.mockResolvedValue(answer([draft("a")], false))],
      ["a lost connection", () => draftsMock.mockRejectedValue(new TypeError("Failed to fetch"))],
    ])("counts %s as a failure", async (_, fail) => {
      fail();
      await showHome();
      expect(screen.getByText("Couldn't load drafts.")).toBeTruthy();
      expect(screen.queryByText("No saved drafts.")).toBeNull();
      expect(rows()).toHaveLength(0);
    });

    it("shows a skeleton, never an empty list, until Gmail answers", async () => {
      const gmail = deferred();
      draftsMock.mockImplementationOnce(() => gmail.promise);
      await showHome();
      expect(screen.getByRole("status", { name: "Loading drafts" }).getAttribute("aria-busy")).toBe("true");
      expect(screen.queryByText("No saved drafts.")).toBeNull();
      expect(screen.queryByText("Couldn't load drafts.")).toBeNull();
      // The title stays, and so do the attention cards: only this part waits.
      expect(screen.getByRole("heading", { level: 2, name: "Saved drafts" })).toBeTruthy();

      await land(gmail, [draft("a", { subject: "Venue contract" })]);
      expect(screen.queryByRole("status", { name: "Loading drafts" })).toBeNull();
      expect(screen.getByText("Venue contract")).toBeTruthy();
    });

    // Every draft listed costs Gmail a call, and Home starts over each time it is visited.
    it("keeps the list for a minute, then asks again", async () => {
      savedDrafts(draft("a", { subject: "Venue contract" }));
      const first = await showHome();
      expect(draftsMock).toHaveBeenCalledTimes(1);

      first.unmount();
      await wait(59_000);
      await showHome();
      expect(screen.getByText("Venue contract")).toBeTruthy();
      expect(draftsMock).toHaveBeenCalledTimes(1);

      cleanup();
      await wait(2_000);
      await showHome();
      expect(draftsMock).toHaveBeenCalledTimes(2);
    });

    it("doesn't ask a second time while Gmail is still answering the first", async () => {
      const gmail = deferred();
      draftsMock.mockImplementationOnce(() => gmail.promise);
      const first = await showHome();
      first.unmount();
      await showHome();
      expect(draftsMock).toHaveBeenCalledTimes(1);

      await land(gmail, [draft("a", { subject: "Venue contract" })]);
      expect(screen.getByText("Venue contract")).toBeTruthy();
    });

    it("doesn't keep a failure", async () => {
      draftsMock.mockResolvedValue(answer({ error: "Gmail is down" }, false));
      const first = await showHome();
      expect(screen.getByText("Couldn't load drafts.")).toBeTruthy();

      // Gmail is back, well inside the minute: a kept failure would still be what the next Home shows.
      first.unmount();
      savedDrafts(draft("a", { subject: "Venue contract" }));
      await showHome();
      expect(screen.getByText("Venue contract")).toBeTruthy();
    });

    // Home asks for drafts as it opens, in step with the briefing rather than after it.
    it("asks for drafts as soon as Home opens, before the briefing has come back", async () => {
      const day = deferred();
      fetchMock.mockImplementationOnce(() => day.promise);
      savedDrafts(draft("a", { subject: "Venue contract" }));
      await showHome();
      // Still waiting on the briefing, and Gmail has already been asked.
      expect(loading()).not.toBeNull();
      expect(draftsMock).toHaveBeenCalledTimes(1);

      await land(day, briefing());
      // The side column used that answer: the same request, not a second one.
      expect(draftsMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Venue contract")).toBeTruthy();
    });

    it("asks again when the side column opens if the early request failed", async () => {
      const day = deferred();
      fetchMock.mockImplementationOnce(() => day.promise);
      draftsMock.mockResolvedValueOnce(answer({ error: "Gmail hiccup" }, false));
      draftsMock.mockImplementation(async () => answer([draft("a", { subject: "Venue contract" })]));
      await showHome();
      expect(draftsMock).toHaveBeenCalledTimes(1);

      await land(day, briefing());
      // The failure wasn't kept, so the column isn't left saying it couldn't load.
      expect(draftsMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Venue contract")).toBeTruthy();
      expect(screen.queryByText("Couldn't load drafts.")).toBeNull();
    });

    // Opening a draft, or the Drafts folder, is how one gets sent or deleted, and Home must not then call it Not sent.
    it("asks again after a draft or all drafts are opened, since they may change there", async () => {
      savedDrafts(draft("a"), draft("b"), draft("c"), draft("d"));
      const first = await showHome();
      emailRequests(() => fireEvent.click(rows()[0]));
      first.unmount();
      const second = await showHome();
      expect(draftsMock).toHaveBeenCalledTimes(2);

      fireEvent.click(screen.getByRole("button", { name: "See all drafts" }));
      second.unmount();
      await showHome();
      expect(draftsMock).toHaveBeenCalledTimes(3);
    });
  });

  describe("Waiting and later", () => {
    const later = () => {
      const summary = screen.getByText("Waiting and later").closest("summary") as HTMLElement;
      return { summary, details: summary.closest("details") as HTMLDetailsElement };
    };
    const waiting = { ...holds(lakeside), ...tasks(dueOn("t1", "Plan the fall workshops", "2026-10-26"), dueOn("t2", "Order name badges", null)) };

    it("keeps later work folded", async () => {
      await showWith(waiting);
      const { summary, details } = later();
      expect(details.open).toBe(false);
      // A hold and two tasks: one count for all of it.
      expect(within(summary).getByText("3")).toBeTruthy();
      expect(within(summary).getByText("Nothing to do now")).toBeTruthy();
    });

    // Its words, count and note are separate boxes, so the page's text carries the spaces a screen reader needs between them.
    it("keeps its words, its count and its note apart", async () => {
      await showWith(waiting);
      expect(later().summary.textContent).toBe("Waiting and later 3 Nothing to do now");
    });

    it("opens onto what is waiting, each row going where it lives", async () => {
      taskList(dueOn("t1", "Plan the fall workshops", "2026-10-26"), dueOn("t2", "Order name badges", null));
      await showWith(waiting);
      const { summary, details } = later();
      fireEvent.click(summary);
      expect(details.open).toBe(true);

      const rowsIn = within(details).getAllByRole("button");
      // Holds first, then tasks by day, the undated last; the day is said beside the title.
      expect(rowsIn.map((row) => row.textContent)).toEqual([
        "Hold for Lakeside UniversityExpires Fri, Oct 23",
        "Plan the fall workshopsDue Mon, Oct 26",
        "Order name badges",
      ]);

      // The hold opens in its own box over Home, as its card would, and each task in its own edit box. An open box covers
      // the other rows, so each is closed before the next.
      fireEvent.click(rowsIn[0]);
      await settle();
      expect(screen.getByRole("dialog", { name: "Hold for Lakeside University" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await settle();

      fireEvent.click(rowsIn[1]);
      await settle();
      expect(within(screen.getByTestId("edit-box")).getByText("Plan the fall workshops")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await settle();

      fireEvent.click(rowsIn[2]);
      await settle();
      expect(within(screen.getByTestId("edit-box")).getByText("Order name badges")).toBeTruthy();

      expect(props.onOpenTasks).not.toHaveBeenCalled();
      expect(props.onOpenHolds).not.toHaveBeenCalled();
      expect(props.onOpenCrm).not.toHaveBeenCalled();
    });

    it("routes a row as the attention cards route theirs", async () => {
      // The briefing only makes hold and task rows today, but a row's target can be any kind a card's can.
      const row = (key: string, target: LaterItem["target"]): LaterItem => ({ key, title: `Row ${key}`, when: null, target });
      const onOpenHold = vi.fn();
      const onOpenTask = vi.fn();
      render(
        <HomeSide
          later={[
            row("a", { type: "thread", threadId: "th-9" }), row("b", { type: "person", id: "p-9" }), row("c", { type: "crm" }),
            row("d", { type: "hold", id: "h-9" }), row("e", { type: "task", id: "t-9" }),
          ]}
          onOpenHold={onOpenHold} onOpenTask={onOpenTask} onOpenCrm={props.onOpenCrm}
        />,
      );
      await settle();
      const [thread, person, crmRow, hold, task] = screen.getAllByRole("button", { name: /^Row / });

      expect(emailRequests(() => fireEvent.click(thread))).toEqual([{ threadId: "th-9", requestId: expect.any(String) }]);
      expect(props.onOpenCrm).not.toHaveBeenCalled();
      fireEvent.click(person);
      expect(crm.open).toHaveBeenCalledWith({ kind: "people", id: "p-9" });
      expect(props.onOpenCrm).not.toHaveBeenCalled();
      fireEvent.click(crmRow);
      expect(props.onOpenCrm).toHaveBeenCalledTimes(1);
      fireEvent.click(hold);
      expect(onOpenHold).toHaveBeenCalledWith("h-9");
      fireEvent.click(task);
      expect(onOpenTask).toHaveBeenCalledWith("t-9");
    });

    it("isn't there when nothing is waiting", async () => {
      // A task due today needs you now: it is a card, not a later row.
      await showWith(tasks(dueToday("t1", "Send the proposal")));
      expect(screen.queryByText("Waiting and later")).toBeNull();
      expect(screen.queryByText("Nothing to do now")).toBeNull();
    });
  });

  describe("CRM links", () => {
    it("counts the reminders and opens the CRM", async () => {
      // Replies and follow-ups are the reminders; what is coming up isn't.
      await showWith(crmCounts({ your_move: 3, follow_up: 2, coming_up: 4, needs_review: 0 }));
      expect(screen.getByText("5 CRM reminders")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Open CRM" }));
      expect(props.onOpenCrm).toHaveBeenCalledTimes(1);
    });

    it("counts the suggestions to review and opens the CRM too", async () => {
      await showWith(crmCounts({ your_move: 1, needs_review: 6 }));
      fireEvent.click(screen.getByRole("button", { name: "6 CRM suggestions to review" }));
      expect(props.onOpenCrm).toHaveBeenCalledTimes(1);
    });

    it("says one in the singular", async () => {
      await showWith(crmCounts({ your_move: 1, follow_up: 0, needs_review: 1 }));
      expect(screen.getByText("1 CRM reminder")).toBeTruthy();
      expect(screen.getByRole("button", { name: "1 CRM suggestion to review" })).toBeTruthy();
    });

    it("says no reminders, but leaves out suggestions when there are none", async () => {
      await showWith(crmCounts({ needs_review: 0 }));
      expect(screen.getByText("0 CRM reminders")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Open CRM" })).toBeTruthy();
      expect(screen.queryByText(/suggestions? to review/)).toBeNull();
    });

    it("tells a screen reader what Open CRM opens", async () => {
      await showWith(crmCounts({ your_move: 3, follow_up: 2 }));
      const described = document.getElementById(screen.getByRole("button", { name: "Open CRM" }).getAttribute("aria-describedby") ?? "");
      expect(described?.textContent).toBe("5 CRM reminders");
    });

    // What the CRM holds that is more than two weeks old is no card, but the count says it is there.
    const withOlder = (older: number) => ({ followUps: { counts: { your_move: 2 }, items: [], older } });

    it("counts older CRM reminders", async () => {
      await showWith(withOlder(212));
      const line = screen.getByText("212 older CRM reminders").closest(".home-crm-link") as HTMLElement;
      expect(within(line).getByText("More than two weeks old.")).toBeTruthy();
      fireEvent.click(within(line).getByRole("button", { name: "Open CRM" }));
      expect(props.onOpenCrm).toHaveBeenCalledTimes(1);
      // The current reminders keep their own line, with a button of its own.
      expect(screen.getByText("2 CRM reminders")).toBeTruthy();
      expect(screen.getAllByRole("button", { name: "Open CRM" })).toHaveLength(2);

      // Nothing older: no line, and no second Open CRM.
      fetchMock.mockImplementation(async () => answer(briefing(withOlder(0))));
      refresh();
      await settle();
      expect(screen.queryByText(/older CRM reminders?/)).toBeNull();
      expect(screen.queryByText("More than two weeks old.")).toBeNull();
      expect(screen.getAllByRole("button", { name: "Open CRM" })).toHaveLength(1);
    });

    it("says one older reminder in the singular", async () => {
      await showWith(withOlder(1));
      expect(screen.getByText("1 older CRM reminder")).toBeTruthy();
      expect(screen.queryByText("1 older CRM reminders")).toBeNull();
    });

    it("tells a screen reader what the older line's Open CRM opens", async () => {
      await showWith(withOlder(212));
      const line = screen.getByText("212 older CRM reminders").closest(".home-crm-link") as HTMLElement;
      const ids = (within(line).getByRole("button", { name: "Open CRM" }).getAttribute("aria-describedby") ?? "").split(" ");
      expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual(["212 older CRM reminders", "More than two weeks old."]);
    });

    it("keeps the older line apart from the reminders and the suggestions", async () => {
      await showWith({ followUps: { counts: { your_move: 2, needs_review: 3 }, items: [], older: 212 } });
      const reminders = screen.getByText("2 CRM reminders").closest(".home-crm-link") as HTMLElement;
      const older = screen.getByText("212 older CRM reminders").closest(".home-crm-link") as HTMLElement;
      const suggestions = screen.getByRole("button", { name: "3 CRM suggestions to review" });
      // The current reminders, the older ones, then the suggestions, each its own row.
      expect(reminders.nextElementSibling).toBe(older);
      expect(older.nextElementSibling).toBe(suggestions);
    });

    it("has no CRM links when the CRM couldn't load", async () => {
      await showWith({ failed: ["crm"] });
      expect(screen.queryByText(/^\d+ CRM (reminders?|suggestions? to review)$/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Open CRM" })).toBeNull();
      // The cards' own line still says what failed.
      expect(screen.getByText("Couldn't load CRM reminders.")).toBeTruthy();
    });
  });
});

describe("Schedule strip", () => {
  const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
    id: "planning", title: "Planning meeting", time: "10:00 AM", startIso: iso("10:00"), endIso: iso("10:30"),
    minutes: 30, attendees: ["Kevin Lin", "Sam Rivera"], ...over,
  });
  const solo = (id: string, title: string, time: string, minutes: number) => item({ id, title, time, minutes, attendees: [] });
  const handlers = { onPrepare: vi.fn(), onOpenCalendar: vi.fn(), onRetry: vi.fn() };
  const strip = (s: DaySchedule) => <DayScheduleStrip schedule={s} {...handlers} />;
  const region = () => screen.getByRole("region", { name: "Today's schedule" });

  beforeEach(() => {
    for (const fn of Object.values(handlers)) fn.mockReset();
  });

  it("reads a long meeting in hours, not hundreds of minutes", () => {
    const later = [solo("court", "Court hearing", "10:00 AM", 420)];
    render(strip({ state: "next", focus: item({ minutes: 90 }), startsIn: 40, later }));
    const button = within(region()).getByRole("button");
    const details = within(button).getByText("Planning meeting").nextElementSibling as HTMLElement;
    expect(details.textContent).toBe("Kevin Lin & Sam Rivera · 1 hr 30 min");
    expect(within(details).getByText("1 hr 30 min").className).toBe("day-duration");
    expect(within(region()).getByText("7 hr")).toBeTruthy();
    expect(region().textContent).not.toContain("420 minutes");
  });

  it("makes the next meeting one Prepare button, with up to two later ones beside it", () => {
    const later = [solo("proposal", "Proposal work", "1:00 PM", 45), solo("budget", "Budget review", "3:00 PM", 60), solo("wrap", "Wrap-up", "4:30 PM", 15)];
    render(strip({ state: "next", focus: item(), startsIn: 40, later }));
    const button = within(region()).getByRole("button");
    expect(button.textContent).toContain("Up next · in 40 minutes");
    expect(within(button).getByText("Planning meeting")).toBeTruthy();
    // The line reads as it always has; "30 minutes" is a span of its own so a narrow line can't break between the number and the word.
    const details = within(button).getByText("Planning meeting").nextElementSibling as HTMLElement;
    expect(details.textContent).toBe("Kevin Lin & Sam Rivera · 30 minutes");
    expect(within(details).getByText("30 minutes").className).toBe("day-duration");
    expect(within(button).getByText("Prepare")).toBeTruthy();
    fireEvent.click(button);
    expect(handlers.onPrepare).toHaveBeenCalledWith(item());
    expect(handlers.onOpenCalendar).not.toHaveBeenCalled();

    expect(within(region()).getByText("Later · 1:00 PM")).toBeTruthy();
    expect(within(region()).getByText("Proposal work")).toBeTruthy();
    expect(within(region()).getByText("45 minutes")).toBeTruthy();
    expect(within(region()).getByText("Later · 3:00 PM")).toBeTruthy();
    expect(within(region()).getByText("1 hr")).toBeTruthy();
    expect(within(region()).queryByText("Wrap-up")).toBeNull();
  });

  it("opens the calendar while a meeting is on", () => {
    render(strip({ state: "now", focus: item(), endsIn: 20, later: [] }));
    const button = within(region()).getByRole("button");
    expect(button.textContent).toContain("Now · ends in 20 minutes");
    expect(within(button).queryByText("Prepare")).toBeNull();
    fireEvent.click(button);
    expect(handlers.onOpenCalendar).toHaveBeenCalledTimes(1);
    expect(handlers.onPrepare).not.toHaveBeenCalled();
  });

  it("leaves out what the calendar didn't say", () => {
    const { rerender } = render(strip({ state: "next", focus: item({ attendees: [] }), startsIn: 75, later: [] }));
    expect(within(region()).getByText("Up next · in 1 hr 15 min")).toBeTruthy();
    expect(within(region()).getByText("30 minutes")).toBeTruthy();

    rerender(strip({ state: "now", focus: item({ endIso: null, minutes: null }), endsIn: null, later: [] }));
    expect(within(region()).getByText("Now")).toBeTruthy();
    expect(within(region()).getByText("Kevin Lin & Sam Rivera")).toBeTruthy();

    // Nothing to say about who or how long: no empty line under the title.
    rerender(strip({ state: "now", focus: item({ endIso: null, minutes: null, attendees: [] }), endsIn: null, later: [] }));
    expect(within(region()).getByText("Planning meeting").nextElementSibling).toBeNull();
  });

  it("says when the day has no meetings, or none left", () => {
    const { rerender } = render(strip({ state: "clear" }));
    expect(region().textContent).toContain("No meetings today.");
    rerender(strip({ state: "done" }));
    expect(region().textContent).toContain("That's it for meetings today.");
    expect(within(region()).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(region()).getByRole("button", { name: "View calendar" }));
    expect(handlers.onOpenCalendar).toHaveBeenCalledTimes(1);
  });

  it("offers Try again when the calendar couldn't load", () => {
    render(strip({ state: "unavailable" }));
    expect(region().textContent).toContain("Couldn't load your calendar.");
    expect(region().textContent).not.toContain("No meetings today.");
    fireEvent.click(within(region()).getByRole("button", { name: "Try again" }));
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
  });
});
