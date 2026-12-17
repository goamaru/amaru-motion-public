/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskLinkedEmails } from "../task-linked-emails";

vi.mock("../task-source-email", () => ({ TaskSourceEmail: ({ messageId, preview }: { messageId: string | null; preview?: { subject: string } }) =>
  <div data-testid="source-email" data-message-id={messageId}>{preview?.subject || (messageId ? "Original source" : "Missing original link")}</div> }));
const link = (messageId: string) => ({ messageId, threadId: `thread-${messageId}`, subject: `Subject ${messageId}`, from: "Person <person@example.test>", to: "reader@example.test", date: "2026-10-22", snippet: "Opening words", attachmentCount: 1, createdAt: "2026-10-22" });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Task linked emails", () => {
  it("shows the original and several added emails, deduplicates the source, and only reads link metadata", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json([link("original"), link("a"), link("b")]));
    vi.stubGlobal("fetch", fetcher);
    render(<TaskLinkedEmails taskId="task-1" sourceMessageId="original" />);
    expect(await screen.findByText("Subject b")).toBeTruthy();
    expect(screen.getAllByTestId("source-email").map(node => node.getAttribute("data-message-id"))).toEqual(["original", "a", "b"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("/api/tasks/task-1/emails");
    expect(screen.queryByRole("button", { name: "Remove email link: Subject original" })).toBeNull();
  });

  it("removes only the attachment relationship, leaving other mail and task notes alone", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json([link("a"), link("b")])).mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetcher);
    render(<TaskLinkedEmails taskId="task-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove email link: Subject a" }));
    expect(await screen.findByText(/It’s still in your mailbox/)).toBeTruthy();
    expect(screen.queryByText("Subject a")).toBeNull();
    expect(screen.getByText("Subject b")).toBeTruthy();
    expect(fetcher.mock.calls[1]).toEqual(["/api/tasks/task-1/emails?messageId=a", { method: "DELETE" }]);
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith("/api/email"))).toBe(false);
  });

  it("retains the link on failed removal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json([link("a")])).mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 503 })));
    render(<TaskLinkedEmails taskId="task-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove email link: Subject a" }));
    expect(await screen.findByText(/Couldn’t remove that email link/)).toBeTruthy();
    expect(screen.getByText("Subject a")).toBeTruthy();
  });

  it("keeps the original usable when loading extra links fails, then retries", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json([link("a")])));
    render(<TaskLinkedEmails taskId="task-1" sourceMessageId="original" />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(screen.getByText("Original source")).toBeTruthy();
    expect(await screen.findByText("Subject a")).toBeTruthy();
  });

  it("ignores a late response from the previous task", async () => {
    let resolveOld!: (response: Response) => void;
    const fetcher = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { resolveOld = resolve; })).mockResolvedValueOnce(Response.json([link("new")]));
    vi.stubGlobal("fetch", fetcher);
    const view = render(<TaskLinkedEmails taskId="old-task" />);
    view.rerender(<TaskLinkedEmails taskId="new-task" />);
    expect(await screen.findByText("Subject new")).toBeTruthy();
    resolveOld(Response.json([link("old")]));
    await waitFor(() => expect(screen.queryByText("Subject old")).toBeNull());
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("explains a missing legacy source and still displays newly attached emails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([link("a")])));
    render(<TaskLinkedEmails taskId="task-1" missingOriginal />);
    expect(await screen.findByText("Subject a")).toBeTruthy();
    expect(screen.getByText("Missing original link")).toBeTruthy();
  });
});
