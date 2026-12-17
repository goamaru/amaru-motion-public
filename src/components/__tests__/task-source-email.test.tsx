/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TaskSourceEmail } from "../task-source-email";
import type { FullMessage } from "@/lib/google-gmail";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const original: FullMessage = {
  id: "original", threadId: "conversation", from: 'Dana Organizer <dana@example.com>',
  to: 'Arturo <arturo@example.com>', cc: 'Events <events@example.com>',
  subject: "Original workshop invitation", snippet: "You're invited",
  date: "2026-10-20T16:30:00Z", isRead: false,
  body: `<p>You are invited to the workshop.</p><p>${"Detailed event information. ".repeat(100)}</p><p>Arrival instructions at the very end.</p>`,
  attachments: [{ attachmentId: "invite-pdf", filename: "event-invitation.pdf", mimeType: "application/pdf", size: 1024 }],
};
const reply: FullMessage = {
  ...original, id: "latest", subject: "Re: Original workshop invitation", date: "2026-10-21T16:30:00Z",
  snippet: "Latest reply preview", body: "<p>A newer reply with different details.</p>", attachments: [],
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const show = () => fireEvent.click(screen.getByRole("button", { name: "Show email" }));

describe("TaskSourceEmail", () => {
  it("shows saved subject, sender and date in a collapsed linked-email card without a Gmail request", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    render(<TaskSourceEmail messageId="original" label="Linked email" preview={original} />);
    expect(screen.getByRole("region", { name: "Linked email" })).toBeTruthy();
    expect(screen.getByText(original.subject)).toBeTruthy();
    expect(screen.getByText(/Dana Organizer.*2026/)).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reads only on request and displays the complete original, full headers, and files without changing mail", async () => {
    const fetcher = vi.fn().mockResolvedValue(json(original));
    vi.stubGlobal("fetch", fetcher);
    render(<TaskSourceEmail taskId="task-a" messageId="original" />);
    expect(fetcher).not.toHaveBeenCalled();
    show();
    expect(await screen.findByText("Arrival instructions at the very end.")).toBeTruthy();
    expect(screen.getByText(original.subject)).toBeTruthy();
    expect(screen.getByText(original.from)).toBeTruthy();
    expect(screen.getByText(original.to)).toBeTruthy();
    expect(screen.getByText(original.cc!)).toBeTruthy();
    expect(screen.getByText("event-invitation.pdf")).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("/api/email/original", expect.objectContaining({ cache: "no-store", signal: expect.any(AbortSignal) }));
    expect(fetcher.mock.calls[0][1].method).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Hide email" }));
    show();
    expect(screen.getByText("Arrival instructions at the very end.")).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("loads a conversation only on explicit request and keeps the original open instead of the newest reply", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(original)).mockResolvedValueOnce(json([original, reply]));
    vi.stubGlobal("fetch", fetcher);
    const { container } = render(<TaskSourceEmail messageId="original" />);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Show conversation" }));
    await screen.findByText("2 messages · The original email is open below.");
    expect(fetcher).toHaveBeenLastCalledWith("/api/email/thread/conversation", expect.objectContaining({ cache: "no-store" }));
    expect(container.querySelector('[data-message-id="original"] button.thread-stack-trigger')?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-message-id="latest"] button.thread-stack-trigger')?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("Arrival instructions at the very end.")).toBeTruthy();
    expect(screen.queryByText("A newer reply with different details.")).toBeNull();
  });

  it("preserves an original draft even when the conversation no longer includes it", async () => {
    const draft = { ...original, labels: ["DRAFT"], body: "Unsent original draft text" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(draft)).mockResolvedValueOnce(json([reply])));
    render(<TaskSourceEmail messageId="original" />);
    show();
    expect(await screen.findByText("Draft · Not sent")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show conversation" }));
    await screen.findByText("2 messages · The original email is open below.");
    expect(screen.getByText("Unsent original draft text")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
  });

  it("explains old tasks with no link without requesting or guessing an email", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    render(<TaskSourceEmail messageId={null} />);
    expect(screen.getByText(/This older task has no email link/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show email" })).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("allows retry after a read failure and never substitutes a different message", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(reply)).mockResolvedValueOnce(json(original));
    vi.stubGlobal("fetch", fetcher);
    render(<TaskSourceEmail messageId="original" />);
    show();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(reply.subject)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(original.subject)).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("leaves the original readable when conversation fetch fails and retries independently", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(original)).mockResolvedValueOnce(json({}, 500)).mockResolvedValueOnce(json([original, reply]));
    vi.stubGlobal("fetch", fetcher);
    render(<TaskSourceEmail messageId="original" />);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Show conversation" }));
    await screen.findByRole("alert");
    expect(screen.getByText("Arrival instructions at the very end.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try conversation again" }));
    await screen.findByText("2 messages · The original email is open below.");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("aborts and ignores stale reads when the dialog changes tasks", async () => {
    let finishFirst!: (response: Response) => void;
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirst = resolve; })).mockResolvedValueOnce(json(reply));
    vi.stubGlobal("fetch", fetcher);
    const { rerender } = render(<TaskSourceEmail taskId="first" messageId="original" />);
    show();
    const signal = fetcher.mock.calls[0][1].signal as AbortSignal;
    rerender(<TaskSourceEmail taskId="second" messageId="latest" />);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
    show();
    await screen.findByText(reply.subject);
    await act(async () => { finishFirst(json(original)); });
    expect(screen.queryByText(original.subject)).toBeNull();
    expect(screen.getByText(reply.subject)).toBeTruthy();
  });

  it("discards loaded content when a new task points at the same email", async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(json(original)));
    vi.stubGlobal("fetch", fetcher);
    const { rerender } = render(<TaskSourceEmail taskId="first" messageId="original" />);
    show();
    await screen.findByText(original.subject);
    rerender(<TaskSourceEmail taskId="second" messageId="original" />);
    expect(screen.queryByText(original.subject)).toBeNull();
    show();
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  });

  it("ignores a stale conversation fetch after switching tasks", async () => {
    let finishConversation!: (response: Response) => void;
    const fetcher = vi.fn().mockResolvedValueOnce(json(original))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishConversation = resolve; }))
      .mockResolvedValueOnce(json(reply));
    vi.stubGlobal("fetch", fetcher);
    const { rerender } = render(<TaskSourceEmail taskId="first" messageId="original" />);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Show conversation" }));
    const signal = fetcher.mock.calls[1][1].signal as AbortSignal;
    rerender(<TaskSourceEmail taskId="second" messageId="latest" />);
    expect(signal.aborted).toBe(true);
    show();
    await screen.findByText(reply.subject);
    await act(async () => { finishConversation(json([original, reply])); });
    expect(screen.queryByText("Arrival instructions at the very end.")).toBeNull();
    expect(screen.getByText("A newer reply with different details.")).toBeTruthy();
  });
});
