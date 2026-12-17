import { describe, it, expect } from "vitest";
import { TOOL_DEFINITIONS } from "@/lib/ai-tools";
import { TOOL_INPUT_SCHEMAS } from "@/lib/bridge-tool-schemas";
import { MOTION_TOOL_NAMES } from "@/lib/claude-format";

/**
 * Tools are declared in THREE places, and nothing but this test holds them
 * together:
 *
 *   1. ai-tools.ts TOOL_DEFINITIONS — JSON schemas, the MLX/OpenAI path
 *   2. the MCP bridge's TOOL_INPUT_SCHEMAS — Zod shapes, the Claude path
 *   3. claude-format.ts MOTION_TOOL_NAMES — the --allowedTools list
 *
 * The failure mode is silent in every direction. A model never reports a tool
 * it was not offered, so a tool missing from (2) simply never fires over the
 * bridge, and one missing from (3) is actively forbidden while both other
 * registries look correct.
 */
describe("tool registry parity", () => {
  it("exposes the same tools on the MLX and MCP paths", () => {
    const mlx = TOOL_DEFINITIONS.map((t) => t.function.name).sort();
    const mcp = Object.keys(TOOL_INPUT_SCHEMAS).sort();
    expect(mcp).toEqual(mlx);
  });

  it("allows every tool on the Claude backend too", () => {
    const mlx = TOOL_DEFINITIONS.map((t) => t.function.name).sort();
    expect([...MOTION_TOOL_NAMES].sort()).toEqual(mlx);
  });

  it("exposes the same parameters for every tool", () => {
    for (const def of TOOL_DEFINITIONS) {
      const params = def.function.parameters as {
        properties: Record<string, unknown>;
      };
      const mlxKeys = Object.keys(params.properties).sort();
      const mcpKeys = Object.keys(TOOL_INPUT_SCHEMAS[def.function.name] ?? {}).sort();
      expect(mcpKeys, `parameter drift in ${def.function.name}`).toEqual(mlxKeys);
    }
  });
});
