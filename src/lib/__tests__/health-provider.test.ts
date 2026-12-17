import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ assistant: vi.fn(), backend: vi.fn(), claude: vi.fn(), query: vi.fn() }));
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query } }));
vi.mock("@/lib/assistant-provider", () => ({ checkAssistantHealth: mocks.assistant }));
vi.mock("@/lib/assistant-backend", () => ({ getAssistantBackend: mocks.backend }));
vi.mock("@/lib/claude-cli", () => ({ checkClaudeHealth: mocks.claude }));
import { GET } from "@/app/api/health/route";
beforeEach(() => { vi.resetAllMocks(); mocks.query.mockResolvedValue({ rows: [{ check: 1 }] }); mocks.backend.mockResolvedValue("mlx"); });
describe("active provider health", () => {
  it("reports OpenAI rather than checking the legacy MLX endpoint", async () => {
    mocks.assistant.mockResolvedValue({ backend: "openai", available: true, detail: "Model access confirmed" });
    const response = await GET(); expect(response.status).toBe(200);
    expect((await response.json()).checks).toEqual({ postgres: { ok: true }, openai: { ok: true, detail: "Model access confirmed" } });
  });
  it("reports missing OpenAI configuration as degraded", async () => {
    mocks.assistant.mockResolvedValue({ backend: "openai", available: false, detail: "No API key" });
    expect((await GET()).status).toBe(503); expect(mocks.claude).not.toHaveBeenCalled();
  });
  it("retains the separately selected Claude check", async () => {
    mocks.backend.mockResolvedValue("claude"); mocks.claude.mockResolvedValue({ available: true, detail: "Ready" });
    expect((await GET()).status).toBe(200); expect(mocks.assistant).not.toHaveBeenCalled();
  });
});
