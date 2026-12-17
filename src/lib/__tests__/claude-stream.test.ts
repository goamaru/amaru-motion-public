import { describe, it, expect } from "vitest";
import { parseClaudeStreamLine } from "@/lib/claude-stream";

describe("parseClaudeStreamLine", () => {
  it("extracts incremental text deltas", () => {
    const line = JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } },
    });
    expect(parseClaudeStreamLine(line)).toEqual([{ kind: "text", text: "Hello" }]);
  });

  it("extracts tool_use blocks from assistant messages", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "mcp__motion__create_task", input: { title: "x" } }] },
    });
    expect(parseClaudeStreamLine(line)).toEqual([
      { kind: "tool_use", name: "mcp__motion__create_task", input: { title: "x" } },
    ]);
  });

  it("marks a successful result", () => {
    const line = JSON.stringify({ type: "result", subtype: "success", result: "Done" });
    expect(parseClaudeStreamLine(line)).toEqual([{ kind: "result", success: true, text: "Done", error: undefined }]);
  });

  it("marks a failed result", () => {
    const line = JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, result: "" });
    const out = parseClaudeStreamLine(line);
    expect(out[0]).toMatchObject({ kind: "result", success: false });
    expect((out[0] as { error?: string }).error).toBeTruthy();
  });

  it("ignores blank, unparseable, and uninteresting lines", () => {
    expect(parseClaudeStreamLine("")).toEqual([]);
    expect(parseClaudeStreamLine("not json")).toEqual([]);
    expect(parseClaudeStreamLine(JSON.stringify({ type: "system", subtype: "init" }))).toEqual([]);
  });
});
