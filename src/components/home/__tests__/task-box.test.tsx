/** @vitest-environment jsdom */
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Task } from "@/lib/types";
import { TaskBox } from "../task-box";

/* The box Open task opens over Home: the task's own edit box, or a small box that says why there is none.
   The edit box has its own tests, so it is stubbed here: what is checked is what the box hands it and what
   it does once the stub saves or closes. The task list is faked at fetch, so nothing reaches the server. */

type EditBoxProps = {
  task: Task; open: boolean; onOpenChange(open: boolean): void; onSaved(): void; allTasks: Task[]; overlayClassName?: string;
};
// Shows the task and how many tasks it was given. Save closes it first and then reports the save, as the real one does.
// Save takes focus as it mounts, the way the real edit box's title field does. It keeps the classes it was given for
// its backdrop, so a test can see what the box asks of the real edit box's dim.
vi.mock("@/components/edit-task-dialog", () => ({
  EditTaskDialog: ({ task, open, onOpenChange, onSaved, allTasks, overlayClassName }: EditBoxProps) => open ? (
    <div data-testid="edit-box" data-overlay-class={overlayClassName}>
      <p>{task.title}</p>
      <p data-testid="task-count">{allTasks.length}</p>
      <button type="button" autoFocus onClick={() => { onOpenChange(false); onSaved(); }}>Save</button>
    </div>
  ) : null,
}));

/** A task as /api/tasks?flat=true lists it. Say only what a test changes. */
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: "Send the proposal", description: null, priority: 2, estimated_minutes: null, deadline: null,
  status: "pending", project: null, category: null, recurring_rule: null, source: "manual", source_ref: null,
  scheduled_start: null, scheduled_end: null, parent_id: null, sort_order: 0, google_event_id: null,
  completed_at: null, project_id: null, planned_start: null, planned_end: null,
  created_at: "2026-10-20T12:00:00Z", updated_at: "2026-10-20T12:00:00Z", ...over,
});
const proposal = task("t1");
const venue = task("t2", { title: "Book the venue" });

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((r) => { resolve = r; });
  return { promise, resolve };
}

// What the server answers for the task list. A test swaps it to change the answer, or to hold it back.
let list: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
const handlers = { onClose: vi.fn(), onChanged: vi.fn(), onOpenTasks: vi.fn() };
// What the task rail listens for: tells it to load its tasks again.
const tasksUpdated = vi.fn();
const show = (taskId = "t1") => render(<TaskBox taskId={taskId} {...handlers} />);
/**
 * Home's side of it: a button that opens the box, and the box taking itself away when it asks to close. `refocus`
 * is Home putting focus back on that button as it closes the box, as it will for a card's Open task button.
 * "Earlier" is something else a test can have focus before the box opens.
 */
function Opener({ refocus = false }: { refocus?: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button type="button">Earlier</button>
      <button type="button" ref={button} onClick={() => setOpen(true)}>Open task</button>
      {open && (
        <TaskBox
          taskId="t1"
          {...handlers}
          onClose={() => {
            handlers.onClose();
            setOpen(false);
            if (refocus) button.current?.focus();
          }}
        />
      )}
    </>
  );
}
/** Focuses the opener and clicks it, as a keyboard user does. */
function openFromButton() {
  render(<Opener />);
  const opener = screen.getByRole("button", { name: "Open task" });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}
const pause = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  for (const fn of Object.values(handlers)) fn.mockReset();
  tasksUpdated.mockReset();
  window.addEventListener("amaru:tasks-updated", tasksUpdated);
  list = vi.fn(async () => reply([proposal, venue]));
  vi.stubGlobal("fetch", list);
});
afterEach(() => {
  cleanup();
  window.removeEventListener("amaru:tasks-updated", tasksUpdated);
  vi.unstubAllGlobals();
});

describe("Task box", () => {
  it("opens the task's own edit box", async () => {
    show();
    const editBox = await screen.findByTestId("edit-box");
    expect(within(editBox).getByText("Send the proposal")).toBeTruthy();
    // The edit box offers every task as a blocker, so it gets the whole list and not only this task.
    expect(within(editBox).getByTestId("task-count").textContent).toBe("2");
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0][0]).toBe("/api/tasks?flat=true");
    // Nothing is said and nothing closed or refreshed just because the box opened.
    expect(screen.queryByText("Getting the task…")).toBeNull();
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(handlers.onChanged).not.toHaveBeenCalled();
  });

  it("refreshes Home after a save", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(handlers.onChanged).toHaveBeenCalledTimes(1);
    expect(tasksUpdated).toHaveBeenCalledTimes(1);
    // The edit box closes itself on a save: that is the one close, and saving adds no second.
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it("says when the task is already done", async () => {
    list.mockImplementation(async () => reply([task("t1", { status: "done" }), venue]));
    show();
    expect(await screen.findByText("That task is already done.")).toBeTruthy();
    expect(screen.queryByTestId("edit-box")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "All tasks" }));
    expect(handlers.onOpenTasks).toHaveBeenCalledTimes(1);
  });

  it("says when the task is gone", async () => {
    list.mockImplementation(async () => reply([]));
    show();
    expect(await screen.findByText("That task isn't in your list any more.")).toBeTruthy();
    expect(screen.queryByTestId("edit-box")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "All tasks" }));
    expect(handlers.onOpenTasks).toHaveBeenCalledTimes(1);
  });

  it("says it is getting the task while the list is on its way", async () => {
    const pending = deferred();
    list.mockImplementation(() => pending.promise);
    show();
    expect(screen.getByText("Getting the task…")).toBeTruthy();
    // A screen reader is told the box is busy; there is nothing to edit or to leave for yet.
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByTestId("edit-box")).toBeNull();
    expect(screen.queryByRole("button", { name: "All tasks" })).toBeNull();

    await act(async () => { pending.resolve(reply([proposal, venue])); });
    expect(await screen.findByTestId("edit-box")).toBeTruthy();
    expect(screen.queryByText("Getting the task…")).toBeNull();
  });

  // The edit box always takes over from the small box, whose dim is already up, so its backdrop mustn't fade in again:
  // between the two the dim would drop away for a moment and come back.
  it("hands the edit box a backdrop that is already on, where the small box's fades in", async () => {
    const pending = deferred();
    list.mockImplementation(() => pending.promise);
    show();
    const smallBackdrop = document.querySelector('[data-slot="dialog-overlay"]')?.className.split(/\s+/) ?? [];
    expect(smallBackdrop).toContain("data-open:animate-in");
    expect(smallBackdrop.some((name) => name.includes("animate-none"))).toBe(false);

    await act(async () => { pending.resolve(reply([proposal, venue])); });
    const editBox = await screen.findByTestId("edit-box");
    // Marked important, so it beats the backdrop's own fade-in whatever order Tailwind writes the two rules in.
    expect(editBox.dataset.overlayClass ?? "").toMatch(/(^|\s)data-open:animate-none!(\s|$)/);
  });

  describe("when the list can't load", () => {
    it.each([
      ["the server fails", () => Promise.resolve(reply({ error: "Database unavailable" }, 503))],
      ["the answer isn't a list", () => Promise.resolve(reply({ tasks: [] }))],
      ["the connection drops", () => Promise.reject(new TypeError("Failed to fetch"))],
    ])("says so when %s, and asks again on Try again", async (_case, fail) => {
      list.mockImplementationOnce(fail);
      show();
      expect(await screen.findByText("Couldn't load this task.")).toBeTruthy();
      expect(screen.queryByTestId("edit-box")).toBeNull();
      // Nothing to leave for: the task isn't known to be done or gone.
      expect(screen.queryByRole("button", { name: "All tasks" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByTestId("edit-box")).toBeTruthy();
      expect(list).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("Couldn't load this task.")).toBeNull();
    });
  });

  describe("focus", () => {
    it("moves into the small box, and goes back to what opened it when the box closes", async () => {
      list.mockImplementation(async () => reply([]));
      const opener = openFromButton();
      const message = await screen.findByRole("heading", { name: "That task isn't in your list any more." });
      await waitFor(() => expect(document.activeElement).toBe(message));

      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });

    it("leaves focus where Home puts it when the box closes", async () => {
      list.mockImplementation(async () => reply([]));
      render(<Opener refocus />);
      // Safari doesn't focus a button on click, so something else has focus when the box opens, and Base UI would give
      // focus back to that.
      screen.getByRole("button", { name: "Earlier" }).focus();
      const opener = screen.getByRole("button", { name: "Open task" });
      fireEvent.click(opener);
      await screen.findByText("That task isn't in your list any more.");

      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      // Base UI gives focus back in a microtask, after the box is gone. Look only once it has had its chance.
      await pause(50);
      expect(document.activeElement).toBe(opener);
    });

    it("stays in the edit box when it takes over from the loading box", async () => {
      const pending = deferred();
      list.mockImplementation(() => pending.promise);
      openFromButton();
      const loading = await screen.findByRole("heading", { name: "Getting the task…" });
      await waitFor(() => expect(document.activeElement).toBe(loading));

      await act(async () => { pending.resolve(reply([proposal, venue])); });
      const save = await screen.findByRole("button", { name: "Save" });
      // The loading box goes away as the edit box arrives. Closing a box hands focus back to the page behind it, and
      // doing that here would leave focus outside the edit box. Give that hand-back time to happen before looking.
      await pause(50);
      expect(document.activeElement).toBe(save);
    });

    it("stays in the box when Try again takes its own button away", async () => {
      list.mockImplementationOnce(async () => reply({ error: "boom" }, 500));
      show();
      const again = await screen.findByRole("button", { name: "Try again" });
      // The second request is held back, so the box is still waiting when focus is checked.
      list.mockImplementationOnce(() => deferred().promise);
      again.focus();
      fireEvent.click(again);

      // Without a move, focus would fall to the page behind the box when the button goes.
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Getting the task…" }));
    });
  });

  it("closes from the small box", async () => {
    list.mockImplementation(async () => reply([]));
    show();
    await screen.findByText("That task isn't in your list any more.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    // Closing is not leaving for the task list.
    expect(handlers.onOpenTasks).not.toHaveBeenCalled();
  });

  it("starts over when it is given another task", async () => {
    const { rerender } = show();
    await screen.findByText("Send the proposal");

    rerender(<TaskBox taskId="t2" {...handlers} />);
    // The new task is looked up, and the last one's box is not kept under its title.
    expect(await screen.findByText("Book the venue")).toBeTruthy();
    expect(screen.queryByText("Send the proposal")).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });
});
