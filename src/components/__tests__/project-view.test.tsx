/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ProjectView } from "@/components/project-view";
import { MARATHON, WORKSHOP, fakeProjectsApi, marathonRows, otherRows, type FakeApi } from "./project-fixtures";

/* One project, as Arturo sees it: the pills, the card under a pill, Focus, and finishing a task.
   The API is faked at fetch from real-shaped rows; nothing here reaches a server. */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

let api: FakeApi;
function show(
  rows = marathonRows(),
  props: Partial<Parameters<typeof ProjectView>[0]> = {},
  extra?: Parameters<typeof fakeProjectsApi>[1]
) {
  api = fakeProjectsApi(rows, extra);
  vi.stubGlobal("fetch", api.fetch);
  return render(<ProjectView initialProject={MARATHON} backLabel="All projects" {...props} />);
}
const pill = (name: RegExp) => screen.findByRole("button", { name });
const badge = () => document.querySelector(".pp-head .pp-badge")?.textContent;
const sent = () => api.requests.filter(({ url, method }) => url.includes("/api/email/outbox") || url.includes("/schedule") || (url.startsWith("/api/email/drafts") && method !== "GET"));

beforeEach(() => {
  // jsdom has no scrolling; the timeline scrolls an opened phase into view.
  Element.prototype.scrollIntoView = vi.fn();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Project timeline", () => {
  it("adds a real step beneath the selected phase and refreshes its next action", async () => {
    show(marathonRows().filter((row) => row.parent_id === null));
    fireEvent.click(await pill(/^Execution,/));
    const card = await screen.findByRole("region", { name: "Execution details" });
    fireEvent.click(within(card).getByRole("button", { name: "Add step" }));
    const form = within(card).getByRole("form", { name: "Add step to Execution" });
    fireEvent.change(within(form).getByLabelText("What needs to happen?"), { target: { value: "Prepare the event materials" } });
    fireEvent.change(within(form).getByLabelText(/Due date/), { target: { value: "2027-02-01" } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(card).getByRole("checkbox", { name: "Prepare the event materials" })).toBeTruthy());
    expect(api.requests.find(({ url, method }) => url === "/api/tasks" && method === "POST")?.body).toEqual({
      title: "Prepare the event materials", parent_id: "execution", project_id: "p1", priority: 3, deadline: "2027-02-01",
    });
    expect(sent()).toHaveLength(0);
  });

  it("colours each phase by its own status and names it on the pill", async () => {
    show();
    expect(await pill(/^Outreach, Needs attention, 2 of 3 tasks complete, ends Dec 4$/)).toBeTruthy();
    // Planning's window has opened, but it isn't the work at hand: blue, not green and not yellow.
    expect(await pill(/^Planning, Upcoming, 0 of 2 tasks complete/)).toBeTruthy();
    expect(await pill(/^Execution, Upcoming, 0 of 1 tasks complete, ends Mar 5$/)).toBeTruthy();
    expect(badge()).toBe("Needs attention");
    expect(screen.getByText("Outreach needs attention")).toBeTruthy();
    expect(screen.getByText("Send invitation draft is due tomorrow.", { selector: ".pp-signal p" })).toBeTruthy();
    expect(screen.getByText("2 of 8 tasks complete")).toBeTruthy();
  });

  it("opens the phase with the next step, and each pill opens its own card beneath it", async () => {
    show();
    const outreach = await screen.findByRole("region", { name: "Outreach details" });
    expect(within(outreach).getByText("OUTREACH · NEEDS ATTENTION")).toBeTruthy();
    expect(within(outreach).getByText("2 / 3 · Ends Dec 4")).toBeTruthy();

    // The reported bug: Execution's card had no name and the wrong colour. It is labelled and blue.
    const execution = await pill(/^Execution,/);
    fireEvent.click(execution);
    const card = await screen.findByRole("region", { name: "Execution details" });
    expect(execution.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest", behavior: "instant" });
    expect(within(card).getByText("EXECUTION · UPCOMING")).toBeTruthy();
    expect(within(card).getByText("0 / 1 · Ends Mar 5")).toBeTruthy();
    expect(within(card).getByText("Starts Jan 19")).toBeTruthy();
    expect(card.closest(".pp-lane")?.classList.contains("pp-tone-upcoming")).toBe(true);
    expect(execution.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("region", { name: "Outreach details" })).toBeNull();

    // The same pill closes it.
    fireEvent.click(execution);
    expect(screen.queryByRole("region", { name: "Execution details" })).toBeNull();
    expect(execution.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes an open card with Escape and puts focus back on its pill", async () => {
    show();
    const card = await screen.findByRole("region", { name: "Outreach details" });
    fireEvent.keyDown(within(card).getByRole("checkbox"), { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Outreach details" })).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Outreach,/);
  });

  it("clears the warning only once the flagged task is done, and Undo brings it back", async () => {
    show();
    const card = await screen.findByRole("region", { name: "Outreach details" });
    fireEvent.click(within(card).getByRole("checkbox", { name: "Send invitation draft" }));

    await waitFor(() => expect(badge()).toBe("On track"));
    expect(api.requests).toContainEqual({ method: "PATCH", url: "/api/tasks/send", body: { status: "done" } });
    expect(await pill(/^Outreach, Complete, 3 of 3 tasks complete/)).toBeTruthy();
    expect(await pill(/^Planning, Ready to start, 0 of 2/)).toBeTruthy();
    expect(screen.getByText("3 of 8 tasks complete")).toBeTruthy();
    expect(screen.getByText("Next: Confirm the planning budget.")).toBeTruthy();
    expect(screen.getByText(/"Send invitation draft" is done\. Outreach: 3 of 3 done\./)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(badge()).toBe("Needs attention"));
    expect(api.requests).toContainEqual({ method: "PATCH", url: "/api/tasks/send", body: { status: "pending" } });
  });

  it("puts a task back at once when its save fails, even if the reload fails too", async () => {
    let offline = false;
    show(marathonRows(), {}, (url) =>
      offline && (url.startsWith("/api/tasks/") || url.endsWith("/timeline"))
        ? new Response(JSON.stringify({ error: "Network down" }), { status: 503 })
        : null
    );
    const card = await screen.findByRole("region", { name: "Outreach details" });
    offline = true;
    fireEvent.click(within(card).getByRole("checkbox", { name: "Send invitation draft" }));

    expect(await screen.findByText(/Couldn't save "Send invitation draft"\. Nothing changed; try again\./)).toBeTruthy();
    expect(badge()).toBe("Needs attention");
    expect(await pill(/^Outreach, Needs attention, 2 of 3 tasks complete/)).toBeTruthy();
  });

  it("puts back the status a task had when Undo is pressed, not just pending", async () => {
    const rows = marathonRows();
    rows.find((task) => task.id === "send")!.status = "in_progress";
    show(rows);
    const card = await screen.findByRole("region", { name: "Outreach details" });
    fireEvent.click(within(card).getByRole("checkbox", { name: "Send invitation draft" }));
    await waitFor(() => expect(badge()).toBe("On track"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(badge()).toBe("Needs attention"));
    expect(api.requests).toContainEqual({ method: "PATCH", url: "/api/tasks/send", body: { status: "in_progress" } });
  });

  it("says a project that hasn't begun starts, not started", async () => {
    api = fakeProjectsApi(otherRows());
    vi.stubGlobal("fetch", api.fetch);
    render(<ProjectView initialProject={WORKSHOP} />);
    expect(await screen.findByText("Starts Oct 26")).toBeTruthy();
    await waitFor(() => expect(badge()).toBe("Upcoming"));
  });

  it("keeps a warning while another problem remains", async () => {
    show(marathonRows({ venueDue: "2026-10-20" }));
    await waitFor(() => expect(badge()).toBe("Action needed"));
    // The worse problem leads: Logistics opens, red, with its reason.
    const card = await screen.findByRole("region", { name: "Logistics details" });
    expect(within(card).getByText("Confirm venue and catering is 2 days overdue.")).toBeTruthy();

    fireEvent.click(within(card).getByRole("checkbox", { name: "Confirm venue and catering" }));
    // Outreach's invitation is still due tomorrow, so the project still needs attention.
    await waitFor(() => expect(badge()).toBe("Needs attention"));
    expect(await pill(/^Outreach, Needs attention/)).toBeTruthy();
  });

  it("measures the chart again after it was hidden, never laying out at a hidden screen's 0 width", async () => {
    // A screen in the background measures 0 wide; coming back, it measures what it is now.
    let stageWidth = 850;
    const observers: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: () => void) { observers.push(() => this.callback()); }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return { width: this.classList.contains("pp-stage") ? stageWidth : 0 } as DOMRect;
    });
    const resize = (width: number) => act(() => {
      stageWidth = width;
      observers.forEach((notify) => notify());
    });

    show();
    const execution = await pill(/^Execution,/);
    const wide = parseFloat(execution.style.left);
    expect(wide).toBeGreaterThan(400);

    resize(0);
    expect(parseFloat(execution.style.left)).toBe(wide);

    resize(360);
    expect(parseFloat(execution.style.left)).toBeLessThan(200);
    expect(execution.closest(".pp-lane")?.classList.contains("is-compact")).toBe(true);
  });

  it("puts empty and undated work where it can be seen, and never invents dates for it", async () => {
    const rows = marathonRows();
    rows.push({ ...rows[0], id: "sponsor", title: "Sponsorship", planned_start: null, planned_end: null, sort_order: 9 });
    show(rows);
    expect(await screen.findByText("Not on the timeline yet: set dates to place these.")).toBeTruthy();
    const chip = screen.getByRole("button", { name: "Sponsorship, Upcoming, 0 of 1 tasks complete" });
    fireEvent.click(chip);
    const card = await screen.findByRole("region", { name: "Sponsorship details" });
    fireEvent.keyDown(within(card).getByRole("checkbox"), { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Sponsorship details" })).toBeNull();
    expect(document.activeElement).toBe(chip);
  });
});

describe("Focus", () => {
  it("shows one step large, with a timer that only Arturo starts and that changes nothing", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Focus" }));

    expect(await screen.findByText("FOCUS · ONE STEP AT A TIME")).toBeTruthy();
    const card = screen.getByRole("region", { name: "Outreach details" });
    expect(within(card).getByRole("heading", { name: "Send invitation draft", level: 3 })).toBeTruthy();
    expect(within(card).getByText("Due tomorrow. It is the last task left in Outreach.")).toBeTruthy();
    expect(within(card).getByText("Lena wants it before Friday.")).toBeTruthy();
    expect(within(card).getByText("About 10 min estimate")).toBeTruthy();
    expect(within(card).getByText("Then: Confirm the planning budget (Planning)")).toBeTruthy();
    // The signal steps aside in Focus: the step itself is on screen.
    expect(screen.queryByText("Outreach needs attention")).toBeNull();

    fireEvent.click(within(card).getByRole("button", { name: "Start" }));
    expect(within(card).getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(badge()).toBe("Needs attention");
    expect(api.requests.some(({ method }) => method === "PATCH")).toBe(false);
  });

  it("offers Draft with AI on an email task only, writes nothing from an empty box, and sends nothing", async () => {
    const email = { id: "msg-123", threadId: "thr-1", subject: "Invitation", from: "Lena Ortega <lena@example.org>", to: "arturo@goamaru.com", date: "", snippet: "", body: "<p>Could you send it?</p>", labels: ["INBOX"], isRead: true };
    const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    show(marathonRows(), {}, (url) => (url === "/api/email/msg-123" ? answer(email) : url.startsWith("/api/email/thread/thr-1") ? answer([email]) : null));
    fireEvent.click(await screen.findByRole("button", { name: "Focus" }));
    const card = await screen.findByRole("region", { name: "Outreach details" });
    fireEvent.click(within(card).getByRole("button", { name: "Draft with AI" }));
    const draft = await screen.findByRole("region", { name: "Draft with AI" });
    expect(await within(draft).findByText("Replying to Lena Ortega · Invitation")).toBeTruthy();
    expect(within(draft).queryByRole("button", { name: /send/i })).toBeNull();
    fireEvent.click(within(draft).getByRole("button", { name: "Write with AI" }));
    expect(within(draft).getByText("Tell the AI what to say first. It writes from your notes, never from nothing.")).toBeTruthy();
    expect(api.requests.some(({ url }) => url === "/api/draft")).toBe(false);

    // Planning's budget task came from no email: no drafting there.
    fireEvent.click(await pill(/^Planning,/));
    const planning = await screen.findByRole("region", { name: "Planning details" });
    expect(within(planning).getByRole("heading", { name: "Confirm the planning budget" })).toBeTruthy();
    expect(within(planning).queryByRole("button", { name: "Draft with AI" })).toBeNull();
    expect(sent()).toEqual([]);
    expect(badge()).toBe("Needs attention");
  });

  it("keeps the times a kept Gmail draft offers held, when the words here are cleared", async () => {
    const email = { id: "msg-123", threadId: "thr-1", subject: "Invitation", from: "Lena Ortega <lena@example.org>", to: "arturo@goamaru.com", date: "", snippet: "", body: "<p>Could you send it?</p>", labels: ["INBOX"], isRead: true };
    const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    const hold = { id: "hold-1", status: "pending", proposedTimes: [{}, {}, {}], expiresAt: "2026-10-30T16:00:00.000Z" };
    show(marathonRows(), {}, (url) => {
      if (url === "/api/email/msg-123") return answer(email);
      if (url.startsWith("/api/email/thread/thr-1")) return answer([email]);
      if (url === "/api/draft") {
        return answer({ draft: "Hi Lena,\n\nHere it is. Any of these times work.", hold, meetingType: { id: "intro", name: "Intro call", durationMinutes: 30 } });
      }
      if (url === "/api/email/drafts") return answer({ draftId: "draft-1" });
      if (url.startsWith("/api/holds/")) return answer({ ok: true });
      return null;
    });
    fireEvent.click(await screen.findByRole("button", { name: "Focus" }));
    const card = await screen.findByRole("region", { name: "Outreach details" });
    fireEvent.click(within(card).getByRole("button", { name: "Draft with AI" }));
    const draft = await screen.findByRole("region", { name: "Draft with AI" });
    await within(draft).findByText("Replying to Lena Ortega · Invitation");
    fireEvent.change(within(draft).getByRole("textbox"), { target: { value: "send it, offer times next week" } });
    fireEvent.click(within(draft).getByRole("button", { name: "Write with AI" }));
    expect(await within(draft).findByText(/This reply offers times held on your calendar/)).toBeTruthy();

    fireEvent.click(within(draft).getByRole("button", { name: "Keep as Gmail draft" }));
    expect(await within(draft).findByText("Saved to your Gmail drafts. Nothing was sent, and the task is still open.")).toBeTruthy();
    fireEvent.click(within(draft).getByRole("button", { name: "Clear" }));
    expect(await within(draft).findByText("Cleared here. The Gmail draft you kept is still in Drafts.")).toBeTruthy();
    expect(api.requests.some(({ url }) => url.startsWith("/api/holds/"))).toBe(false);
    expect(api.requests.some(({ url }) => url.includes("/api/email/outbox") || url.includes("/schedule"))).toBe(false);
  });

  it("marks the step done from Focus and moves on to what is next", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Focus" }));
    const card = await screen.findByRole("region", { name: "Outreach details" });
    fireEvent.click(within(card).getByRole("button", { name: "Mark done" }));
    await waitFor(() => expect(badge()).toBe("On track"));
    const done = screen.getByRole("region", { name: "Outreach details" });
    expect(within(done).getByText("Every task in Outreach is done.")).toBeTruthy();
    fireEvent.click(within(done).getByRole("button", { name: "Open Planning" }));
    const planning = await screen.findByRole("region", { name: "Planning details" });
    expect(within(planning).getByRole("heading", { name: "Confirm the planning budget" })).toBeTruthy();
    // The button that was pressed has gone: focus moves to the phase it opened.
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Planning,/));
  });

  it("opens straight into Focus when Home asks for a step", async () => {
    show(marathonRows(), { openRequest: { requestId: "r1", projectId: "p1", phaseId: "planning", focus: true } });
    const planning = await screen.findByRole("region", { name: "Planning details" });
    expect(within(planning).getByRole("heading", { name: "Confirm the planning budget" })).toBeTruthy();
    expect(screen.getByText("FOCUS · ONE STEP AT A TIME")).toBeTruthy();
  });
});

describe("KITT", () => {
  it("hands KITT the project, its status and the step, and asking changes nothing", async () => {
    const onAskKitt = vi.fn();
    show(marathonRows(), { onAskKitt });
    await waitFor(() => expect(badge()).toBe("Needs attention"));
    fireEvent.click(screen.getByRole("button", { name: "KITT" }));

    expect(onAskKitt).toHaveBeenCalledTimes(1);
    const context = onAskKitt.mock.calls[0][0];
    expect(context.label).toBe("Spring Benefit Breakfast · Needs attention");
    expect(context.text).toContain("Status: Needs attention — Send invitation draft is due tomorrow.");
    expect(context.text).toContain("- Outreach: Needs attention, 2 of 3 done");
    expect(context.text).toContain("**The step in front of me:** Send invitation draft (Outreach)");
    expect(badge()).toBe("Needs attention");
    expect(api.requests.some(({ method }) => method !== "GET")).toBe(false);
  });

  it("isn't offered where KITT isn't on screen", async () => {
    show();
    await waitFor(() => expect(badge()).toBe("Needs attention"));
    expect(screen.queryByRole("button", { name: "KITT" })).toBeNull();
  });
});
