// Pure parsing of `claude -p --output-format stream-json` NDJSON lines.
// No I/O and no Node-only imports — safe to unit test in isolation.

export type ClaudeStreamEvent =
  | { kind: "text"; text: string }
  | { kind: "tool_use"; name: string; input: unknown }
  | { kind: "result"; success: boolean; text: string; error?: string };

interface RawEvent {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
  event?: { type?: string; delta?: { type?: string; text?: string } };
  message?: { content?: Array<{ type?: string; name?: string; input?: unknown }> };
}

/**
 * Parse one line of stream-json output into zero or more normalized events.
 * Returns [] for blank, unparseable, or uninteresting lines.
 */
export function parseClaudeStreamLine(line: string): ClaudeStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  let obj: RawEvent;
  try {
    obj = JSON.parse(trimmed) as RawEvent;
  } catch {
    return [];
  }

  // Incremental assistant text (requires --include-partial-messages)
  if (obj.type === "stream_event") {
    const ev = obj.event;
    if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
      return [{ kind: "text", text: ev.delta.text }];
    }
    return [];
  }

  // Tool invocations arrive as content blocks on assistant messages
  if (obj.type === "assistant") {
    const out: ClaudeStreamEvent[] = [];
    for (const block of obj.message?.content ?? []) {
      if (block?.type === "tool_use" && block.name) {
        out.push({ kind: "tool_use", name: block.name, input: block.input });
      }
    }
    return out;
  }

  // Final completion
  if (obj.type === "result") {
    const subtype = obj.subtype;
    const isError = obj.is_error === true || (typeof subtype === "string" && subtype !== "success");
    const text = typeof obj.result === "string" ? obj.result : "";
    return [
      {
        kind: "result",
        success: !isError,
        text,
        error: isError ? text || `Claude run failed (${subtype ?? "error"})` : undefined,
      },
    ];
  }

  return [];
}
