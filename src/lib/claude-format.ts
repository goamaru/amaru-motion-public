// Pure helpers for assembling the `claude -p` invocation. No I/O.
// ClaudeConfig is imported type-only so this module never loads the DB layer.
import type { ClaudeConfig } from "@/lib/assistant-backend";

export const MOTION_TOOL_NAMES = [
  "email_search",
  "email_read_thread",
  "email_read_message",
  "schedule_tasks",
  "create_task",
  "create_calendar_event",
  "suggest_hold_times",
  "create_hold",
  "update_task_status",
  "draft_email_reply",
  "list_tasks",
  "find_free_slots",
  "list_calendar_events",
  "move_calendar_event",
  "update_calendar_event",
  "delete_calendar_event",
] as const;

export const ALLOWED_TOOLS = MOTION_TOOL_NAMES.map((n) => `mcp__motion__${n}`).join(",");
export const DISALLOWED_TOOLS = "Read,Edit,Write,Bash,WebFetch,WebSearch,Glob,Grep,NotebookEdit,Task";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export function buildPrompt(history: ChatTurn[] | undefined, userMessage: string): string {
  const parts: string[] = [];
  const recent = (history ?? []).slice(-20);
  if (recent.length > 0) {
    parts.push("# Conversation so far");
    for (const m of recent) {
      parts.push(`${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`);
    }
    parts.push("\n# Current request");
  }
  parts.push(userMessage);
  return parts.join("\n");
}

export function buildMcpConfig(cfg: ClaudeConfig): string {
  return JSON.stringify({
    mcpServers: {
      motion: {
        type: "http",
        url: cfg.mcpUrl,
        headers: { Authorization: `Bearer ${cfg.bridgeSecret}` },
      },
    },
  });
}

/** Strip secrets from any text before it is surfaced to UI or logs. Caps length. */
export function sanitize(text: string, cfg: { oauthToken?: string; bridgeSecret?: string }): string {
  let out = text;
  if (cfg.oauthToken) out = out.split(cfg.oauthToken).join("[redacted]");
  if (cfg.bridgeSecret) out = out.split(cfg.bridgeSecret).join("[redacted]");
  return out.slice(0, 500);
}
