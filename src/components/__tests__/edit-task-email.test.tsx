/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditTaskDialog } from "../edit-task-dialog";
import type { Task } from "@/lib/types";
import type { FullMessage } from "@/lib/google-gmail";

vi.mock("@/lib/task-actions", () => ({ addDependency: vi.fn(), removeDependency: vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const task: Task = {
  id: "task-invitation", title: "Reply to workshop invitation", description: "My saved notes",
  priority: 2, estimated_minutes: 15, deadline: null, status: "pending", project: null,
  category: null, recurring_rule: null, source: "email", source_ref: "original-mail",
  scheduled_start: null, scheduled_end: null, parent_id: null, sort_order: 0,
  google_event_id: null, completed_at: null, project_id: null, planned_start: null,
  planned_end: null, created_at: "2026-10-22T12:00:00Z", updated_at: "2026-10-22T12:00:00Z",
};
const original: FullMessage = {
  id: "original-mail", threadId: "thread-workshop", from: "Dana <dana@example.com>",
  to: "Arturo <arturo@example.com>", subject: "Workshop invitation", snippet: "Join us",
  date: "2026-10-21T12:00:00Z", isRead: false, body: "<p>All the original workshop details.</p>", attachments: [],
};
const added: FullMessage = {
  ...original, id: "added-mail", subject: "Venue confirmation", body: "<p>The attached venue confirmation.</p>",
};
const json = (data: unknown) => new Response(JSON.stringify(data));

describe("EditTaskDialog email context", () => {
  it("reads original and attached mail without submitting or overwriting the user's task edits", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url: input, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      if (input === "/api/tasks/task-invitation/emails") return json([{
        messageId: added.id, threadId: added.threadId, subject: added.subject, from: added.from, date: added.date,
      }]);
      if (input === "/api/email/original-mail") return json(original);
      if (input === "/api/email/added-mail") return json(added);
      if (input === "/api/tasks/task-invitation" && method === "PATCH") return json(task);
      throw new Error(`Unexpected request ${method} ${input}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();
    render(<EditTaskDialog task={task} open onSaved={onSaved} onOpenChange={onOpenChange} allTasks={[task]} />);
    const title = screen.getByLabelText("Title") as HTMLTextAreaElement;
    const notes = screen.getByLabelText("Description") as HTMLTextAreaElement;
    fireEvent.change(title, { target: { value: "My revised action title" } });
    fireEvent.change(notes, { target: { value: "My own decision and follow-up notes" } });

    fireEvent.click(within(screen.getByRole("region", { name: "Original email" })).getByRole("button", { name: "Show email" }));
    await screen.findByText("All the original workshop details.");
    const linked = await screen.findByRole("region", { name: "Attached email" });
    fireEvent.click(within(linked).getByRole("button", { name: "Show email" }));
    await screen.findByText("The attached venue confirmation.");
    expect(title.value).toBe("My revised action title");
    expect(notes.value).toBe("My own decision and follow-up notes");
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(calls.filter((call) => call.method === "PATCH")).toEqual([{
      url: "/api/tasks/task-invitation", method: "PATCH", body: {
        title: "My revised action title", description: "My own decision and follow-up notes",
        priority: 2, status: "pending", estimated_minutes: 15, planned_start: null, planned_end: null,
      },
    }]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("EditTaskDialog's backdrop", () => {
  // Home's task box hands it a backdrop that is already on, so the dim doesn't blink as it takes over.
  it("takes the backdrop classes it is given", () => {
    // The attached emails never answer: only the backdrop is looked at.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(<EditTaskDialog task={task} open onSaved={vi.fn()} onOpenChange={vi.fn()} allTasks={[task]} overlayClassName="x" />);

    expect(document.querySelector('[data-slot="dialog-overlay"]')?.classList.contains("x")).toBe(true);
  });
});
