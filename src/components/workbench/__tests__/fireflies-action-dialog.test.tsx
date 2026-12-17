/** @vitest-environment jsdom */

/**
 * Regression guard for "I can't scroll the Fireflies meeting notes" on a phone.
 *
 * Stacked on a narrow screen, the meeting's header and summary sat pinned above
 * the action-item list inside a popup that clips its overflow. A long summary
 * filled the space, so the action items and the Create button below it were
 * cut off with nothing to scroll.
 *
 * jsdom has no layout engine, so these tests pin the structure instead: the
 * summary scrolls together with the action items, and the buttons stay
 * outside that scroll region.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FirefliesMeetingPreview } from "@/lib/fireflies";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { FirefliesActionDialog } from "../fireflies-action-dialog";

const SUMMARY = "A long recap of the conversation. ".repeat(60).trim();

const meetings: FirefliesMeetingPreview[] = [
  {
    id: "meeting-1",
    title: "Weekly sync",
    date: "2026-10-05T20:00:00.000Z",
    durationMinutes: 57,
    transcriptUrl: "https://app.fireflies.ai/view/meeting-1",
    organizerEmail: "owner@example.test",
    participants: [],
    summary: SUMMARY,
    actionItems: [
      { id: "item-1", text: "Send the revised proposal", assignee: null, dueDate: null },
      { id: "item-2", text: "Book the follow-up call", assignee: null, dueDate: null },
    ],
  },
  {
    id: "meeting-2",
    title: "Intro call",
    date: "2026-10-04T05:45:00.000Z",
    durationMinutes: 30,
    transcriptUrl: null,
    organizerEmail: null,
    participants: [],
    summary: null,
    actionItems: [],
  },
];

const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollIntoView.mockReset();
  // jsdom does not implement scrollIntoView.
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ createdCount: 1, skippedCount: 0 })
        : Response.json({ meetings })
    )
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openDialog() {
  render(<FirefliesActionDialog />);
  fireEvent.click(screen.getByRole("button", { name: "Fireflies" }));
  return screen.findByText(SUMMARY);
}

describe("FirefliesActionDialog", () => {
  it("scrolls the summary together with the action items", async () => {
    const summary = await openDialog();
    const scroller = summary.closest(".overflow-y-auto");

    expect(scroller).not.toBeNull();
    expect(scroller!.contains(screen.getByText("Send the revised proposal"))).toBe(true);
    expect(scroller!.contains(screen.getByText("Book the follow-up call"))).toBe(true);
    // The meeting list scrolls on its own.
    expect(scroller!.contains(screen.getByText("Intro call"))).toBe(false);
  });

  it("keeps the buttons outside the scroll region, in a row that can wrap", async () => {
    const summary = await openDialog();
    const scroller = summary.closest(".overflow-y-auto")!;
    const create = screen.getByRole("button", { name: "Create selected tasks" });

    expect(scroller.contains(create)).toBe(false);
    const footer = create.closest(".flex-wrap");
    expect(footer).not.toBeNull();
    expect(footer!.contains(screen.getByRole("button", { name: "Select all" }))).toBe(true);
  });

  it("brings the result into view after creating tasks from the footer", async () => {
    await openDialog();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Create selected tasks" }));

    const result = await screen.findByText("Created 1 task.");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" }));
    expect(scrollIntoView.mock.contexts.some((node) => (node as Element).contains(result))).toBe(true);
  });
});
