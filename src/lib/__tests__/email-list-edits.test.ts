import { describe, expect, it } from "vitest";
import { createEmailListEdits } from "../email-list-edits";

const row = (id: string, threadId: string, isRead: boolean, isStarred = false) => ({ id, threadId, isRead, isStarred });
const thread = (threadId: string, messageId = `m-${threadId}`) => ({ scope: "thread" as const, threadId, messageId });

describe("the reader's own read and star changes", () => {
  it("stay over an answer that left Gmail before them", () => {
    const edits = createEmailListEdits(20_000);
    edits.record(thread("t1"), { isRead: true }, 1_000);

    const rows = edits.apply([row("m-t1", "t1", false), row("m-t2", "t2", false)], 5_000);

    expect(rows.map((item) => item.isRead)).toEqual([true, false]);
  });

  it("give way to Gmail's answer once the hold is over", () => {
    const edits = createEmailListEdits(20_000);
    edits.record(thread("t1"), { isRead: true }, 1_000);

    const rows = edits.apply([row("m-t1", "t1", false)], 21_000);

    expect(rows[0].isRead).toBe(false);
  });

  it("cover the whole conversation for a thread action, and one email for a message action", () => {
    const edits = createEmailListEdits(20_000);
    edits.record(thread("t1"), { isStarred: true }, 1_000);
    edits.record({ scope: "message", threadId: "t2", messageId: "m-old" }, { isRead: true }, 1_000);

    const rows = edits.apply([row("m-new", "t1", true), row("m-t2", "t2", false)], 2_000);

    expect(rows.map((item) => [item.isStarred, item.isRead])).toEqual([[true, true], [false, false]]);
  });

  it("drop a change the reader's action failed to make", () => {
    const edits = createEmailListEdits(20_000);
    edits.record(thread("t1"), { isRead: true }, 1_000);
    edits.forget(thread("t1"));

    expect(edits.apply([row("m-t1", "t1", false)], 2_000)[0].isRead).toBe(false);
  });
});
