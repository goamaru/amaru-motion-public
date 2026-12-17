/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmailOutboxStatus, type EmailOutboxItem } from "../email-outbox-status";

afterEach(cleanup);
const item: EmailOutboxItem = { id: "out-1", subject: "Proposal", to: "maya@example.test", attachmentsCount: 1, statusText: "Sending in 45s", isFailed: false, isSending: false };

describe("toolbar outbox status", () => {
  it("updates the countdown and cancels the identified email without opening the dropdown", () => {
    const onAction = vi.fn();
    const { rerender } = render(<EmailOutboxStatus items={[item]} actionLoading={null} onAction={onAction} />);
    expect(screen.getByRole("button", { name: "Outbox: Sending in 45s" })).toBeTruthy();
    rerender(<EmailOutboxStatus items={[{ ...item, statusText: "Sending in 44s" }]} actionLoading={null} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel scheduled email: Proposal" }));
    expect(onAction).toHaveBeenCalledWith("out-1", "cancel");
    expect(screen.getByRole("button", { name: "Outbox: Sending in 44s" })).toBeTruthy();
  });
  it("keeps every queued email and its actions accessible in the dropdown", async () => {
    const onAction = vi.fn();
    const items = Array.from({ length: 4 }, (_, i) => ({ ...item, id: `out-${i}`, subject: `Proposal ${i}` }));
    render(<EmailOutboxStatus items={items} actionLoading={null} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: /^Outbox:/ }));
    await screen.findByText("Proposal 3");
    fireEvent.click(screen.getAllByRole("button", { name: "Send now" })[3]);
    expect(onAction).toHaveBeenCalledWith("out-3", "send_now");
  });
  it("shows failed mail and a retry, but offers no recall after sending starts", async () => {
    const onAction = vi.fn();
    render(<EmailOutboxStatus items={[{ ...item, isFailed: true, statusText: "Send failed" }, { ...item, id: "sending", isSending: true, statusText: "Sending now..." }]} actionLoading={null} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Outbox: 1 send failed" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry now" }));
    expect(onAction).toHaveBeenCalledWith("out-1", "retry");
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
  });
  it("prevents duplicate actions and keeps action failures visible beside the indicator", () => {
    const onAction = vi.fn();
    render(<EmailOutboxStatus items={[item]} actionLoading="cancel:out-1" error="Could not cancel. Try again." onAction={onAction} />);
    const cancel = screen.getByRole("button", { name: "Cancel scheduled email: Proposal" });
    expect(cancel).toHaveProperty("disabled", true);
    fireEvent.click(cancel);
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Could not cancel. Try again.");
  });
  // Where a cancelled reply went must not be hidden by an earlier failure.
  it("says what became of a cancelled reply, beside any error", () => {
    render(<EmailOutboxStatus items={[]} actionLoading={null} error="Failed to fetch"
      notice="Not sent. It's saved as a draft in its conversation." onAction={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toBe("Failed to fetch");
    expect(screen.getByRole("status").textContent).toBe("Not sent. It's saved as a draft in its conversation.");
  });
  it("disappears when the outbox is empty", () => {
    const { container } = render(<EmailOutboxStatus items={[]} actionLoading={null} onAction={vi.fn()} />);
    expect(container.textContent).toBe("");
  });
});
