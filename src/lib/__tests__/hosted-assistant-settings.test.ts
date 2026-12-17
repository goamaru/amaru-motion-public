import { afterEach, describe, expect, it, vi } from "vitest";
import { hostedSettings, isLocalMlxUpdate } from "../hosted-assistant-settings";
afterEach(() => vi.unstubAllEnvs());

describe("hosted assistant settings", () => {
  const settings = { ai: [
    { key: "mlx_model", label: "MLX Model" },
    { key: "mlx_api_key", label: "MLX Key" },
    { key: "assistant_backend", label: "Assistant Backend (openai | mlx)" },
  ], openai: [{ key: "openai_model", label: "OpenAI Model" }] };
  it("removes MLX controls from hosted settings without changing stored rows", () => {
    vi.stubEnv("VERCEL", "1");
    const result = hostedSettings(settings);
    expect(result.ai.map((entry) => entry.key)).toEqual(["assistant_backend"]);
    expect(result.ai[0].label).not.toContain("mlx");
    expect(result.openai).toEqual(settings.openai);
    expect(settings.ai).toHaveLength(3);
    expect(isLocalMlxUpdate("assistant_backend", " MLX ")).toBe(true);
    expect(isLocalMlxUpdate("mlx_base_url", "https://example.org")).toBe(true);
    expect(isLocalMlxUpdate("assistant_backend", "openai")).toBe(false);
  });
  it("retains local checkout settings", () => {
    vi.stubEnv("VERCEL", "");
    expect(hostedSettings(settings)).toBe(settings);
    expect(isLocalMlxUpdate("assistant_backend", "mlx")).toBe(false);
  });
});
