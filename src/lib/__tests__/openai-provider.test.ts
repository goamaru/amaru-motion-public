import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ config: vi.fn(), openai: vi.fn(), other: vi.fn(), health: vi.fn() }));
vi.mock("@/lib/assistant-config", () => ({ getAssistantConfig: mocks.config }));
vi.mock("@/lib/openai-responses", () => ({ streamOpenAIText: mocks.openai, checkOpenAIHealth: mocks.health }));
vi.mock("@/lib/mlx", () => ({ chatCompletionStream: mocks.other, checkMlxHealth: mocks.other }));
vi.mock("@/lib/vertex", () => ({ streamVertexChat: mocks.other, checkVertexHealth: mocks.other }));
import { checkAssistantHealth, completeAssistantText } from "@/lib/assistant-provider";
beforeEach(() => { vi.resetAllMocks(); mocks.config.mockResolvedValue({ backend: "openai" }); });
describe("OpenAI provider selection for drafting", () => {
  it("uses Luna for a completed draft without sending unsupported sampling options", async () => {
    mocks.openai.mockResolvedValue(new ReadableStream({ start(c) { c.enqueue("A draft"); c.close(); } }));
    const messages = [{ role: "user" as const, content: "My notes" }];
    expect(await completeAssistantText(messages, { temperature: 0.3 })).toBe("A draft");
    expect(mocks.openai).toHaveBeenCalledExactlyOnceWith(messages); expect(mocks.other).not.toHaveBeenCalled();
  });
  it.each([true, false])("never changes providers on failure with fallback flag %s", async (flag) => {
    mocks.openai.mockRejectedValue(new Error("OpenAI unavailable"));
    await expect(completeAssistantText([{ role: "user", content: "Private draft" }], { disableOpenClawFallback: flag })).rejects.toThrow("OpenAI unavailable");
    expect(mocks.other).not.toHaveBeenCalled();
  });
  it("checks the selected provider", async () => {
    mocks.health.mockResolvedValue({ available: false, detail: "No key" });
    expect(await checkAssistantHealth()).toEqual({ backend: "openai", available: false, detail: "No key" });
    expect(mocks.other).not.toHaveBeenCalled();
  });
});
