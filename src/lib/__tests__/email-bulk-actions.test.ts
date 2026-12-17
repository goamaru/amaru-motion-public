import { describe, expect, it, vi } from "vitest";
import {
  MAX_BULK_EMAIL_TARGETS,
  parseBulkEmailTargets,
  runBulkEmailAction,
} from "@/lib/email-bulk-actions";

describe("email bulk actions", () => {
  it("validates targets and deduplicates conversations", () => {
    expect(
      parseBulkEmailTargets([
        { messageId: "message-1", threadId: "thread-1" },
        { messageId: "message-2", threadId: "thread-1" },
        { messageId: "message-3", threadId: "thread-2" },
      ])
    ).toEqual({
      ok: true,
      targets: [
        { messageId: "message-1", threadId: "thread-1" },
        { messageId: "message-3", threadId: "thread-2" },
      ],
    });

    expect(parseBulkEmailTargets([])).toEqual({
      ok: false,
      error: "targets must be a non-empty array",
    });
    expect(
      parseBulkEmailTargets(
        Array.from({ length: MAX_BULK_EMAIL_TARGETS + 1 }, (_, index) => ({
          messageId: `message-${index}`,
          threadId: `thread-${index}`,
        }))
      )
    ).toMatchObject({ ok: false });
  });

  it("continues after an individual failure and reports partial results", async () => {
    const targets = [
      { messageId: "message-1", threadId: "thread-1" },
      { messageId: "message-2", threadId: "thread-2" },
      { messageId: "message-3", threadId: "thread-3" },
    ];
    const perform = vi.fn(async (target: (typeof targets)[number]) => {
      if (target.threadId === "thread-2") throw new Error("temporary failure");
    });

    const result = await runBulkEmailAction(targets, perform, 2);

    expect(perform).toHaveBeenCalledTimes(3);
    expect(result.succeeded.map((target) => target.threadId)).toEqual([
      "thread-1",
      "thread-3",
    ]);
    expect(result.failed.map(({ target }) => target.threadId)).toEqual(["thread-2"]);
  });
});
