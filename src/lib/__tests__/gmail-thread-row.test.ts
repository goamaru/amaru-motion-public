import { describe, expect, it } from "vitest";
import { aggregateThreadRow } from "../gmail-thread-row";

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: "m1",
    threadId: "t1",
    subject: "Contract",
    snippet: "first",
    date: "Mon, 27 Jul 2026 09:00:00 -0400",
    isRead: true,
    isStarred: false,
    ...overrides,
  };
}

describe("aggregateThreadRow", () => {
  it("shows the newest message, the way a conversation row reads", () => {
    const row = aggregateThreadRow([
      message({ id: "m1", snippet: "first" }),
      message({ id: "m2", snippet: "latest" }),
    ]);

    expect(row?.id).toBe("m2");
    expect(row?.snippet).toBe("latest");
  });

  /* Gmail bolds a conversation while anything in it is unread. Reading the
     newest reply does not clear an older message nobody has opened. */
  it("counts the thread unread while any message in it is unread", () => {
    const row = aggregateThreadRow([
      message({ id: "m1", isRead: false }),
      message({ id: "m2", isRead: true }),
    ]);

    expect(row?.isRead).toBe(false);
  });

  it("counts the thread read once every message has been read", () => {
    const row = aggregateThreadRow([
      message({ id: "m1", isRead: true }),
      message({ id: "m2", isRead: true }),
    ]);

    expect(row?.isRead).toBe(true);
  });

  it("keeps the star of an older message the newest reply does not carry", () => {
    const row = aggregateThreadRow([
      message({ id: "m1", isStarred: true }),
      message({ id: "m2", isStarred: false }),
    ]);

    expect(row?.isStarred).toBe(true);
  });

  it("has no row to show for a thread with no messages", () => {
    expect(aggregateThreadRow([])).toBeNull();
  });

  it("leaves a single-message thread exactly as it found it", () => {
    const only = message({ id: "m1", isRead: false, isStarred: true });

    expect(aggregateThreadRow([only])).toEqual(only);
  });
});
