import { describe, it, expect, vi, beforeEach } from "vitest";

const { getSetting, setSetting } = vi.hoisted(() => ({
  getSetting: vi.fn(),
  setSetting: vi.fn(),
}));
vi.mock("@/lib/settings", () => ({ getSetting, setSetting }));

import { getAssistantBackend, getClaudeConfig } from "@/lib/assistant-backend";

beforeEach(() => {
  getSetting.mockReset();
  setSetting.mockReset();
});

describe("getAssistantBackend", () => {
  it("defaults to mlx", async () => {
    getSetting.mockResolvedValue("mlx");
    expect(await getAssistantBackend()).toBe("mlx");
  });
  it("maps any non-claude value to mlx", async () => {
    getSetting.mockResolvedValue("some-legacy-value");
    expect(await getAssistantBackend()).toBe("mlx");
  });
  it("returns claude when set (case-insensitive)", async () => {
    getSetting.mockResolvedValue("Claude");
    expect(await getAssistantBackend()).toBe("claude");
  });
});

describe("getClaudeConfig", () => {
  it("throws a helpful error when the OAuth token is missing", async () => {
    getSetting.mockResolvedValue("");
    await expect(getClaudeConfig()).rejects.toThrow(/OAuth token/i);
  });

  it("generates and persists a bridge secret when empty", async () => {
    getSetting.mockImplementation(async (key: string) =>
      key === "claude_code_oauth_token" ? "tok-123" : ""
    );
    const cfg = await getClaudeConfig();
    expect(cfg.oauthToken).toBe("tok-123");
    expect(cfg.binPath).toBe("claude");
    expect(cfg.bridgeSecret).toMatch(/[0-9a-f-]{36}/);
    expect(setSetting).toHaveBeenCalledWith("mcp_bridge_secret", cfg.bridgeSecret);
    expect(cfg.mcpUrl).toContain("/api/bridge/mcp");
  });

  it("reuses an existing bridge secret without persisting again", async () => {
    getSetting.mockImplementation(async (key: string) => {
      if (key === "claude_code_oauth_token") return "tok-123";
      if (key === "mcp_bridge_secret") return "existing-secret";
      return "";
    });
    const cfg = await getClaudeConfig();
    expect(cfg.bridgeSecret).toBe("existing-secret");
    expect(setSetting).not.toHaveBeenCalled();
  });
});
