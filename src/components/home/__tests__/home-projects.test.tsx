/** @vitest-environment jsdom */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BriefingData } from "@/lib/briefing";
import { PROJECTS_CHANGED_EVENT } from "@/lib/project-plan";
import { HomeView } from "../home-view";
import { resetSavedDraftsCache } from "../home-side";
import { CLOCK, fakeProjectsApi, marathonRows, otherRows, type FakeApi } from "../../__tests__/project-fixtures";

/* Home's projects: the next project step under the schedule, and a preview of each active project,
   read from /api/projects/overview with the same status rules as the project pages. */

vi.mock("@/components/crm/CrmProvider", () => ({ useCrm: () => ({ open: vi.fn() }) }));

const briefing: BriefingData = {
  greeting: "Good morning",
  date: "Thursday, October 22",
  timeZone: CLOCK.timeZone,
  todayKey: CLOCK.todayKey,
  failed: [],
  calendar: { total: 0, events: [] },
  emails: { unread: 0, items: [] },
  tasks: { total: 0, unscheduledCount: 0, items: [] },
  holds: { pending: 0, items: [] },
  followUps: { counts: {}, items: [], older: 0 },
};
const answer = (body: unknown, ok = true) =>
  new Response(JSON.stringify(body), { status: ok ? 200 : 500, headers: { "Content-Type": "application/json" } });

let api: FakeApi;
let overviewFails = false;
const props = {
  onOpenTasks: vi.fn(), onOpenCalendar: vi.fn(), onOpenHolds: vi.fn(),
  onOpenCrm: vi.fn(), onOpenKitt: vi.fn(), onAskKitt: vi.fn(),
  onOpenProject: vi.fn(), onOpenProjects: vi.fn(),
};
const overviewCalls = () => api.requests.filter(({ url }) => url === "/api/projects/overview").length;

beforeEach(() => {
  for (const fn of Object.values(props)) fn.mockReset();
  resetSavedDraftsCache();
  overviewFails = false;
  api = fakeProjectsApi([...marathonRows(), ...otherRows()], (url) => {
    if (url === "/api/briefing") return answer(briefing);
    if (url.startsWith("/api/email/drafts")) return answer([]);
    if (url === "/api/projects/overview" && overviewFails) return answer({ error: "Unavailable" }, false);
    return null;
  });
  vi.stubGlobal("fetch", api.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Home projects", () => {
  it("keeps schedule and next step together, with project previews before the reminder list", async () => {
    render(<HomeView {...props} />);
    const previews = await screen.findByRole("region", { name: "Your projects" });
    const day = screen.getByRole("region", { name: "Your day overview" });
    expect(within(day).getByRole("region", { name: "Today's schedule" })).toBeTruthy();
    expect(within(day).getByRole("region", { name: "Next project step" })).toBeTruthy();
    const attention = screen.getByRole("heading", { name: /^Needs your attention/ });
    expect(day.compareDocumentPosition(previews) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(previews.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts the most pressing project step in Your day, with its reason and due state", async () => {
    render(<HomeView {...props} />);
    const step = await screen.findByRole("region", { name: "Next project step" });
    expect(within(step).getByText("NEXT PROJECT STEP · ACTION NEEDED")).toBeTruthy();
    expect(within(step).getByText("Pull the Q3 placement numbers")).toBeTruthy();
    expect(within(step).getByText("Quarterly partner review · Gather numbers · 2 days overdue · About 45 min")).toBeTruthy();
    expect(within(step).getByText("Pull the Q3 placement numbers is 2 days overdue; Build the review deck is waiting on it.")).toBeTruthy();

    // It opens that task's phase, in Focus.
    fireEvent.click(within(step).getByRole("button", { name: "Take the next step" }));
    expect(props.onOpenProject).toHaveBeenCalledWith({ projectId: "p3", phaseId: "gather", focus: true });
  });

  it("previews each project with its status, real counts, timeline and next action, most pressing first", async () => {
    render(<HomeView {...props} />);
    const section = await screen.findByRole("region", { name: "Your projects" });
    const cards = within(section).getAllByRole("article");
    expect(cards.map((card) => within(card).getByRole("heading").textContent)).toEqual([
      "Quarterly partner review",
      "Spring Benefit Breakfast",
      "Career workshop",
    ]);
    expect(within(cards[0]).getByText("Action needed")).toBeTruthy();
    expect(within(cards[1]).getByText("Needs attention")).toBeTruthy();
    expect(within(cards[1]).getByText("2/8 complete")).toBeTruthy();
    expect(within(cards[1]).getByText("NEEDS YOUR ATTENTION")).toBeTruthy();
    expect(within(cards[1]).getByText("Outreach · Due tomorrow · About 10 min")).toBeTruthy();
    expect(within(cards[1]).getByRole("img", { name: /^Spring Benefit Breakfast: Needs attention, 2 of 8 tasks complete, next Send invitation draft in Outreach$/ })).toBeTruthy();
    // A project that hasn't started is blue and says when it does.
    expect(within(cards[2]).getByText("Upcoming")).toBeTruthy();
    expect(within(cards[2]).getByText("COMING UP")).toBeTruthy();
    expect(within(cards[2]).getByText("Agenda · Starts Oct 26")).toBeTruthy();

    fireEvent.click(within(cards[1]).getByRole("button", { name: "Open project Spring Benefit Breakfast" }));
    expect(props.onOpenProject).toHaveBeenCalledWith({ projectId: "p1", phaseId: "outreach" });
    fireEvent.click(within(section).getByRole("button", { name: "All projects" }));
    expect(props.onOpenProjects).toHaveBeenCalledTimes(1);
  });

  it("reads the change when a project screen finishes a task", async () => {
    render(<HomeView {...props} />);
    await screen.findByText("NEXT PROJECT STEP · ACTION NEEDED");
    api.rows.find((task) => task.id === "q3")!.status = "done";
    act(() => {
      window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
    });
    // The review's warning is resolved; Marathon's invitation, due tomorrow, now leads.
    const step = await screen.findByRole("region", { name: "Next project step" });
    await waitFor(() => expect(within(step).getByText("Send invitation draft")).toBeTruthy());
    expect(within(step).getByText("NEXT PROJECT STEP · NEEDS ATTENTION")).toBeTruthy();
    expect(overviewCalls()).toBe(2);
  });

  // A project's next step can be the task Home just marked done. Fireflies asks on the briefing's event after adding tasks.
  it.each(["amaru:home-refresh", "amaru:briefing-refresh"])("reads the projects again on %s", async (name) => {
    render(<HomeView {...props} />);
    await screen.findByText("NEXT PROJECT STEP · ACTION NEEDED");
    expect(overviewCalls()).toBe(1);

    act(() => {
      window.dispatchEvent(new Event(name));
    });
    await waitFor(() => expect(overviewCalls()).toBe(2));
  });

  it("says when projects couldn't load, and tries again", async () => {
    overviewFails = true;
    render(<HomeView {...props} />);
    expect(await screen.findByText("Couldn't load your projects.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Next project step" })).toBeNull();
    overviewFails = false;
    fireEvent.click(within(screen.getByRole("region", { name: "Your projects" })).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Next project step" })).toBeTruthy();
  });

  it("still shows the projects when the rest of the day couldn't load", async () => {
    api = fakeProjectsApi([...marathonRows(), ...otherRows()], (url) =>
      url === "/api/briefing" ? answer({ error: "Unavailable" }, false) : url.startsWith("/api/email/drafts") ? answer([]) : null
    );
    vi.stubGlobal("fetch", api.fetch);
    render(<HomeView {...props} />);
    expect(await screen.findByText("Couldn't load your day.")).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Next project step" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Your projects" })).toBeTruthy();
  });

  it("asks for no projects where Home can't open one", async () => {
    render(<HomeView {...props} onOpenProject={undefined} onOpenProjects={undefined} />);
    await screen.findByText("Your day", { exact: false });
    await waitFor(() => expect(api.requests.some(({ url }) => url === "/api/briefing")).toBe(true));
    expect(overviewCalls()).toBe(0);
    expect(screen.queryByRole("region", { name: "Your projects" })).toBeNull();
  });
});
