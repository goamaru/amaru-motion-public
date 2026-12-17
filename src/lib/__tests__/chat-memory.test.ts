import { describe, expect, it } from "vitest";
import { selectCompletedConversationTurns } from "@/lib/chat-memory";
import type { ChatMessage } from "@/lib/types";

function message(
  id: string,
  role: "user" | "assistant",
  content: string,
  createdAt: string,
  metadata?: Record<string, unknown>
): ChatMessage {
  return {
    id,
    role,
    content,
    created_at: createdAt,
    metadata: metadata ?? null,
  };
}

describe("selectCompletedConversationTurns", () => {
  it("drops consecutive orphaned legacy prompts and pairs only the latest user with a reply", () => {
    const messages = [
      message("u1", "user", "Old focus request", "2026-07-14T12:00:00Z"),
      message("u2", "user", "Old calendar request", "2026-07-14T12:01:00Z"),
      message("u3", "user", "Current focus request", "2026-07-19T12:00:00Z"),
      message("a3", "assistant", "Current reply", "2026-07-19T12:01:00Z"),
    ];

    expect(selectCompletedConversationTurns(messages).map((item) => item.id)).toEqual([
      "u3",
      "a3",
    ]);
  });

  it("keeps complete metadata-linked turns in user/assistant order", () => {
    const metadata = { source: "chat", status: "complete", turn_id: "turn-1" };
    const messages = [
      message("a1", "assistant", "Reply", "2026-07-21T12:00:00Z", metadata),
      message("u1", "user", "Question", "2026-07-21T12:00:00Z", metadata),
    ];

    expect(selectCompletedConversationTurns(messages).map((item) => item.id)).toEqual([
      "u1",
      "a1",
    ]);
  });

  it("ignores incomplete turns and standalone agent-memory entries", () => {
    const incomplete = { source: "chat", status: "complete", turn_id: "turn-2" };
    const messages = [
      message("u1", "user", "Unfinished", "2026-07-21T12:00:00Z", incomplete),
      message(
        "m1",
        "assistant",
        "Background memory",
        "2026-07-21T12:01:00Z",
        { source: "agent_memory" }
      ),
    ];

    expect(selectCompletedConversationTurns(messages)).toEqual([]);
  });
});
