import { describe, it, expect } from "vitest";
import { buildPrompt, buildMcpConfig, sanitize, ALLOWED_TOOLS } from "@/lib/claude-format";

describe("buildPrompt", () => {
  it("returns just the message when there is no history", () => {
    expect(buildPrompt(undefined, "hi")).toBe("hi");
  });
  it("embeds recent history before the current request", () => {
    const out = buildPrompt([{ role: "user", content: "a" }, { role: "assistant", content: "b" }], "c");
    expect(out).toContain("# Conversation so far");
    expect(out).toContain("User: a");
    expect(out).toContain("Assistant: b");
    expect(out).toContain("# Current request");
    expect(out.trimEnd().endsWith("c")).toBe(true);
  });
});

describe("buildMcpConfig", () => {
  it("builds an http server entry with a bearer header", () => {
    const json = buildMcpConfig({
      oauthToken: "t", model: "", binPath: "claude",
      bridgeSecret: "sek", mcpUrl: "http://localhost:3000/api/bridge/mcp",
    });
    expect(JSON.parse(json)).toEqual({
      mcpServers: {
        motion: {
          type: "http",
          url: "http://localhost:3000/api/bridge/mcp",
          headers: { Authorization: "Bearer sek" },
        },
      },
    });
  });
});

describe("sanitize", () => {
  it("redacts the oauth token and bridge secret", () => {
    const out = sanitize("error tok123 and sek456 here", { oauthToken: "tok123", bridgeSecret: "sek456" });
    expect(out).not.toContain("tok123");
    expect(out).not.toContain("sek456");
    expect(out).toContain("[redacted]");
  });
});

describe("ALLOWED_TOOLS", () => {
  it("namespaces every Motion tool and excludes nothing else", () => {
    expect(ALLOWED_TOOLS.split(",")).toEqual([
      "mcp__motion__email_search",
      "mcp__motion__email_read_thread",
      "mcp__motion__email_read_message",
      "mcp__motion__schedule_tasks",
      "mcp__motion__create_task",
      "mcp__motion__create_calendar_event",
      "mcp__motion__suggest_hold_times",
      "mcp__motion__create_hold",
      "mcp__motion__update_task_status",
      "mcp__motion__draft_email_reply",
      "mcp__motion__list_tasks",
      "mcp__motion__find_free_slots",
      "mcp__motion__list_calendar_events",
      "mcp__motion__move_calendar_event",
      "mcp__motion__update_calendar_event",
      "mcp__motion__delete_calendar_event",
    ]);
  });
});
