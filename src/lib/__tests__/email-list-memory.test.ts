import { describe, expect, it } from "vitest";
import { createEmailListMemory, refreshRowsInPlace, wouldMoveRows } from "../email-list-memory";

const list = (...ids: string[]) => ({ messages: ids.map((id) => ({ id })), nextSnoozeDueAt: null, historyId: null });

describe("remembered mailbox views", () => {
  it("keep the views shown most recently and let the oldest go", () => {
    const memory = createEmailListMemory<{ id: string }>(2);
    memory.remember("primary", list("a"));
    memory.remember("social", list("b"));
    memory.remember("primary", list("a", "c"));
    memory.remember("updates", list("d"));

    expect(memory.recall("social")).toBeUndefined();
    expect(memory.recall("primary")?.messages.map((item) => item.id)).toEqual(["a", "c"]);
    expect(memory.recall("updates")?.messages.map((item) => item.id)).toEqual(["d"]);
  });
});

describe("an answer applied without moving rows", () => {
  it("takes each row's newer state and keeps order and membership", () => {
    const current = [{ id: "a", isRead: false }, { id: "b", isRead: false }];
    const answer = [{ id: "new", isRead: false }, { id: "b", isRead: true }];

    expect(refreshRowsInPlace(current, answer)).toEqual([{ id: "a", isRead: false }, { id: "b", isRead: true }]);
  });

  it("says whether an answer would add, remove or reorder rows", () => {
    const current = [{ id: "a" }, { id: "b" }];

    expect(wouldMoveRows(current, [{ id: "a" }, { id: "b" }])).toBe(false);
    expect(wouldMoveRows(current, [{ id: "b" }, { id: "a" }])).toBe(true);
    expect(wouldMoveRows(current, [{ id: "a" }])).toBe(true);
    expect(wouldMoveRows(current, [{ id: "new" }, { id: "a" }, { id: "b" }])).toBe(true);
  });
});
