/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TasksPopover, type TasksPopoverProps } from "../tasks-popover";
import type { Task } from "@/lib/types";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const task = {
  id: "task-email", title: "Original invitation", source: "email", source_ref: "mail-1",
  priority: 3, status: "pending", deadline: null, description: "Full copied email", subtasks: [],
} as unknown as Task;
const props = (): TasksPopoverProps => ({
  open: true, messageId: "mail-1", createState: "idle",
  onCreateFromEmail: vi.fn(), onEditTask: vi.fn(), onClose: vi.fn(),
});

describe("email task creation results", () => {
  it("refreshes the task list after creation and keeps a direct way to open the saved task", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json([])).mockResolvedValue(Response.json([task]));
    vi.stubGlobal("fetch", request);
    const options = props();
    const { rerender } = render(<TasksPopover {...options} />);
    await screen.findByText("No active tasks");
    fireEvent.click(screen.getByRole("button", { name: "Create task from selected email" }));
    expect(options.onCreateFromEmail).toHaveBeenCalledOnce();
    rerender(<TasksPopover {...options} createState="done" createdTask={task} />);
    await screen.findByRole("button", { name: "Original invitation" });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    rerender(<TasksPopover {...options} createdTask={task} />);
    fireEvent.click(screen.getByRole("button", { name: "Open created task" }));
    expect(options.onEditTask).toHaveBeenCalledWith(task, [task]);
  });

  it("shows a failed email creation next to the action without claiming a task was saved", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([])));
    render(<TasksPopover {...props()} createState="Could not load this email" />);
    await screen.findByText("No active tasks");
    expect(screen.getByRole("alert").textContent).toBe("Could not load this email");
    expect(screen.queryByRole("button", { name: "Open created task" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create task from selected email" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("attaching email to an existing task", () => {
  const existing = { ...task, id: "project-child", title: "Prepare workshop", description: "Keep these notes.", source: "manual", source_ref: null, parent_id: "phase", project_id: "project", project: "Training" } as Task;

  it("finds a project subtask and attaches without changing its notes or creating a new task", async () => {
    const request = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST"
      ? Response.json({ messageId: "mail-1" }, { status: 201 }) : Response.json([task, existing]));
    vi.stubGlobal("fetch", request);
    const options = props();
    render(<TasksPopover {...options} />);
    await screen.findByRole("button", { name: "Prepare workshop" });
    expect(request).toHaveBeenCalledWith("/api/tasks?flat=true");
    fireEvent.change(screen.getByRole("textbox", { name: "Find a task" }), { target: { value: "Training" } });
    expect(screen.queryByRole("button", { name: "Original invitation" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Attach selected email to Prepare workshop" }));
    await screen.findByText('Email attached to “Prepare workshop”.');
    const writes = request.mock.calls.filter(([, init]) => init?.method);
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/api/tasks/project-child/emails");
    expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ messageId: "mail-1" });
    expect(screen.getByRole("button", { name: "Email already attached to Prepare workshop" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open task" }));
    expect(options.onEditTask).toHaveBeenCalledWith(existing, [task, existing]);
    expect(existing.description).toBe("Keep these notes.");
  });

  it("recognizes a legacy source email without creating a duplicate link", async () => {
    const request = vi.fn().mockResolvedValue(Response.json([task]));
    vi.stubGlobal("fetch", request);
    render(<TasksPopover {...props()} />);
    const button = await screen.findByRole("button", { name: "Email already attached to Original invitation" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("keeps the attachment action available after a failure and uses the new selected email on retry", async () => {
    let refuse = true;
    const request = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST"
      ? refuse ? Response.json({ error: "Could not read Gmail. Try again." }, { status: 503 }) : Response.json({ messageId: "mail-2" })
      : Response.json([existing]));
    vi.stubGlobal("fetch", request);
    const options = props();
    const { rerender } = render(<TasksPopover {...options} />);
    fireEvent.click(await screen.findByRole("button", { name: "Attach selected email to Prepare workshop" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not read Gmail");
    expect(screen.queryByRole("button", { name: "Open task" })).toBeNull();
    refuse = false;
    rerender(<TasksPopover {...options} messageId="mail-2" />);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Attach selected email to Prepare workshop" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body))).toEqual({ messageId: "mail-2" });
  });
});

describe("fitting the panel inside the mail card", () => {
  // The card clips whatever passes its bottom edge, so the room is measured from
  // where the panel really opens, not guessed from the window height.
  const box = (top: number, bottom: number) => ({ top, bottom, height: bottom - top }) as DOMRect;
  function renderInCard(cardBottom: number, windowHeight = 1000) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([])));
    vi.stubGlobal("innerHeight", windowHeight);
    const measure = (bottom: number) => function (this: HTMLElement) {
      if (this.classList.contains("email-workspace-card")) return box(134, bottom);
      if (this.classList.contains("tasks-pop")) return box(192, 1072);
      return box(0, 0);
    };
    const rects = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(measure(cardBottom));
    render(<div className="email-workspace-card"><TasksPopover {...props()} /></div>);
    return { panel: screen.getByRole("dialog", { name: "Tasks" }), remeasure: (bottom: number) => rects.mockImplementation(measure(bottom)) };
  }
  afterEach(() => { vi.restoreAllMocks(); });

  it("gives the panel only the room left above the bottom of the card", () => {
    const { panel } = renderInCard(954);
    expect(panel.style.getPropertyValue("--pop-room")).toBe("750px");
  });

  it("stops at the window when the card runs past it", () => {
    const { panel } = renderInCard(954, 700);
    expect(panel.style.getPropertyValue("--pop-room")).toBe("496px");
  });

  it("measures again when the window changes size", () => {
    const { panel, remeasure } = renderInCard(954);
    remeasure(654);
    fireEvent(window, new Event("resize"));
    expect(panel.style.getPropertyValue("--pop-room")).toBe("450px");
  });

  it("keeps a usable panel in a very short window", () => {
    const { panel } = renderInCard(300);
    expect(panel.style.getPropertyValue("--pop-room")).toBe("200px");
  });
});
