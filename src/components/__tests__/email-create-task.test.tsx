/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { email: "reader@example.test" } } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const original = {
  id: "invitation", threadId: "event-thread", from: "Dana <dana@example.test>",
  to: "Reader <reader@example.test>", cc: "Sam <sam@example.test>", subject: "Original event invitation",
  snippet: "Truncated list preview", date: "2026-10-01T12:00:00Z", isRead: true, labels: ["INBOX"],
  body: `<p>${"Original event details. ".repeat(30)}TAIL_OF_ORIGINAL</p>`,
  attachments: [{ filename: "Agenda.pdf", attachmentId: "agenda", mimeType: "application/pdf", size: 500 }],
};
const reply = { ...original, id: "reply", from: "Reader <reader@example.test>", to: "Dana <dana@example.test>",
  subject: "Re: Original event invitation", body: "<p>Thanks, see you there.</p>", attachments: [], labels: ["SENT"] };
let tasks: Record<string, unknown>[];
let requests: Record<string, unknown>[];
let thread: typeof original[];

const scrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => { if (scrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", scrollTo); else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo"); });

beforeEach(() => {
  tasks = []; requests = []; thread = [original, reply];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input, "https://motion.example.test").pathname;
    if (path === "/api/email") return Response.json({ messages: [{ ...original, body: undefined, attachments: undefined }], historyId: "1" });
    if (path === "/api/email/thread/event-thread") return Response.json(thread);
    if (path === "/api/email/invitation") return Response.json(original);
    if (path === "/api/tasks") {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)); requests.push(body);
        const saved = { ...body, id: "task-new", status: "pending", deadline: null, subtasks: [] };
        tasks.push(saved); return Response.json(saved, { status: 201 });
      }
      return Response.json(tasks);
    }
    if (path === "/api/email/changes") return Response.json({ changed: false });
    if (path === "/api/email/unread-counts") return Response.json({ counts: { INBOX: 1 } });
    if (path === "/api/integrations/hubspot") return Response.json({ configured: false });
    return Response.json([]);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("creating tasks from email", () => {
  it("links the earlier email opened in the conversation, preserves full context, and opens the saved task", async () => {
    render(<EmailInbox />);
    await waitFor(() => expect(document.querySelector('[data-message-id="invitation"] .thread-stack-trigger')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-message-id="invitation"] .thread-stack-trigger')!);
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    await screen.findByText("No active tasks");
    fireEvent.click(screen.getByRole("button", { name: "Create task from selected email" }));
    await screen.findByRole("button", { name: "Open created task" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ title: original.subject, source: "email", source_ref: "invitation" });
    expect(requests[0].description).toContain("From: Dana <dana@example.test>");
    expect(requests[0].description).toContain("Cc: Sam <sam@example.test>");
    expect(requests[0].description).toContain("Agenda.pdf");
    expect(requests[0].description).toContain("TAIL_OF_ORIGINAL");
    expect(requests[0].description).not.toContain("Thanks, see you there");
    fireEvent.click(screen.getByRole("button", { name: "Open created task" }));
    await screen.findByRole("dialog", { name: "EDIT TASK" });
    expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toContain("TAIL_OF_ORIGINAL");
  });

  it("loads the exact selected list message before copying its body", async () => {
    render(<EmailInbox />);
    fireEvent.click(await screen.findByRole("button", { name: "Create task from email" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ title: original.subject, source_ref: "invitation" });
    expect(requests[0].description).toContain("TAIL_OF_ORIGINAL");
    expect(requests[0].description).not.toContain("Truncated list preview");
  });
});
