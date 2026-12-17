import { OpenAIConfigurationError, OpenAIStructuredOutputError, OpenAIOutputLimitError } from "@/lib/openai-responses";
import { beforeEach, describe, it, expect, vi } from "vitest";
const mock = vi.hoisted(() => ({
  complete: vi.fn(),
  reserve: vi.fn(),
  finish: vi.fn(),
  settings: vi.fn(),
  configured: vi.fn(),
}));
vi.mock("@/lib/openai-responses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openai-responses")>()),
  completeOpenAIStructured: mock.complete,
  assertOpenAIConfigured: mock.configured,
}));
vi.mock("../store/settings", () => ({ settings: mock.settings }));
vi.mock("../store/usage", () => ({
  reserveUsage: mock.reserve,
  finishUsage: mock.finish,
}));
import {
  classify,
  classificationSchema,
  classificationHash,
  INTRO_FLAG_RULE,
  PITCH_RULE,
  PROMPT_VERSION,
  SCHEMA_VERSION,
  validateClassification,
  ClassificationError,
  classificationFailure,
  summarizeFacts,
  sorterInput,
  sorterInstruction,
} from "../ai/sorter";
import { readFileSync } from "node:fs";
import { dayInNewYork } from "../dates";
const input = {
  participants: [{ name: "Sam", email: "sam@example.org" }],
  messages: [
    {
      direction: "in",
      kind: "human",
      date: "2026-10-01T12:00:00Z",
      sender: "Sam",
      text: "Could we meet next Friday?",
    },
  ],
  candidateDeals: [{ id: "deal1", name: "Pilot", stage: "exploring" }],
};
const result: import("../ai/sorter").Classification = {
  is_business: true,
  latest_message_kind: "human",
  relationship: "prospect",
  summary: "Asked about a meeting",
  label: "Meeting request",
  needs_reply: true,
  followup_needed: true,
  cold_pitch: false,
  has_introduction: false,
  wait_until: null,
  wait_reason: null,
  date_needs_review: true,
  not_interested: false,
  people: [],
  deal: { deal_id: null, confidence: "low" },
  stage_change: { to_stage: null, reason: null, confidence: "low" },
};
const usage = { input_tokens: 100, output_tokens: 40, total_tokens: 140 };
beforeEach(() => {
  vi.clearAllMocks();
  mock.configured.mockResolvedValue(undefined);
  mock.settings.mockResolvedValue({
    stages: [{ key: "exploring" }, { key: "meeting" }],
    ai_max_input_tokens: 8192,
    ai_max_output_tokens: 2048,
  });
  mock.reserve.mockImplementation(
    async () => `usage-${mock.reserve.mock.calls.length}`,
  );
  mock.finish.mockResolvedValue(undefined);
  mock.complete.mockImplementation(
    async (_messages, _name, _schema, _signal, options) => {
      await options.onUsage(usage);
      return { value: result, usage };
    },
  );
});
describe("tool-free CRM sorter", () => {
  it("does not reserve usage or retry a missing connection", async () => {
    mock.configured.mockRejectedValueOnce(new OpenAIConfigurationError("Missing key"));
    await expect(classify(input)).rejects.toMatchObject({
      attempts: 0, reason: { code: "AI_CONFIGURATION_ERROR" },
    });
    expect(mock.reserve).not.toHaveBeenCalled();
    expect(mock.complete).not.toHaveBeenCalled();
    expect(mock.finish).not.toHaveBeenCalled();
    expect(classificationFailure(new OpenAIConfigurationError("PRIVATE"))).toContain("not configured correctly");
    expect(classificationFailure(new OpenAIConfigurationError("PRIVATE"))).not.toContain("PRIVATE");
  });
  it("checks summary configuration before reserving usage", async () => {
    mock.configured.mockRejectedValueOnce(new OpenAIConfigurationError("Missing key"));
    await expect(summarizeFacts({}, "summary")).rejects.toMatchObject({ code: "AI_CONFIGURATION_ERROR" });
    expect(mock.reserve).not.toHaveBeenCalled();
    expect(mock.complete).not.toHaveBeenCalled();
  });
  it("does not repair a configuration change after preflight", async () => {
    mock.complete.mockRejectedValueOnce(new OpenAIConfigurationError("Missing key"));
    await expect(classify(input)).rejects.toMatchObject({ attempts: 1, reason: { code: "AI_CONFIGURATION_ERROR" } });
    expect(mock.complete).toHaveBeenCalledTimes(1);
  });
  it("uses medium for classification and distinguishes an explicit low-effort comparison", async () => {
    const medium = await classify(input);
    const low = await classify(input, "test_drive", undefined, 5, { reasoningEffort: "low" });
    expect(mock.complete.mock.calls[0][4].reasoningEffort).toBe("medium");
    expect(mock.complete.mock.calls[1][4].reasoningEffort).toBe("low");
    expect(medium.reasoningEffort).toBe("medium");
    expect(low.reasoningEffort).toBe("low");
    expect(medium.inputHash).not.toBe(low.inputHash);
  });
  it("preserves measured incomplete-response cost and avoids a futile schema repair", async () => {
    mock.complete.mockImplementationOnce(async (_m, _n, _s, _a, o) => {
      await o.onUsage(usage);
      throw new OpenAIOutputLimitError();
    });
    await expect(classify(input)).rejects.toMatchObject({ attempts: 1, reason: { code: "AI_OUTPUT_LIMIT" } });
    expect(mock.complete).toHaveBeenCalledTimes(1);
    expect(mock.finish).toHaveBeenCalledWith("usage-1", usage);
    expect(classificationFailure(new OpenAIOutputLimitError())).toContain("token allowance");
  });
  it("asks about introductions without changing the versions", () => {
    expect(PROMPT_VERSION).toBe("crm-sorter-3");
    expect(SCHEMA_VERSION).toBe("crm-result-2");
    expect(sorterInstruction(["exploring"], "2026-11-19")).toContain(
      `${PITCH_RULE} ${INTRO_FLAG_RULE}`,
    );
    expect(
      classificationSchema.safeParse({ ...result, has_introduction: true })
        .success,
    ).toBe(true);
    const without = Object.fromEntries(
      Object.entries(result).filter(([key]) => key !== "has_introduction"),
    );
    expect(classificationSchema.safeParse(without).success).toBe(false);
  });
  it("requires the sorter to say whether a thread is a cold sales pitch", () => {
    const without = Object.fromEntries(
      Object.entries(result).filter(([key]) => key !== "cold_pitch"),
    );
    expect(() => classificationSchema.parse(without)).toThrow();
    expect(classificationSchema.parse({ ...result, cold_pitch: true }).cold_pitch).toBe(true);
    expect(classificationSchema.parse(result).cold_pitch).toBe(false);
  });
  it("gives the model the pitch rule", async () => {
    await classify(input);
    expect(PITCH_RULE.startsWith("Set cold_pitch true only when all of these hold:")).toBe(true);
    expect(PITCH_RULE.endsWith("When unsure, false.")).toBe(true);
    expect(mock.complete.mock.calls[0][0][0].content).toContain(PITCH_RULE);
  });
  it("names no staffing among the pitches, and a cut-off email isn't one", () => {
    // A staffing agency may want to partner on preparing its candidates.
    expect(PITCH_RULE).not.toMatch(/staffing/i);
    expect(
      PITCH_RULE.endsWith(
        " If a message is cut off before it says what the sender wants, false. When unsure, false.",
      ),
    ).toBe(true);
  });
  it("says the pitch rule word for word as the design's section 1 does", () => {
    const spec = readFileSync(
      new URL(
        "../../../../docs/superpowers/specs/2026-11-10-cold-pitch-filter-design.md",
        import.meta.url,
      ),
      "utf8",
    );
    const block = /\*(Set cold_pitch true[\s\S]*?When\s+unsure,\s+false\.)\*/.exec(
      spec,
    )?.[1];
    expect(block?.replace(/\s+/g, " ")).toBe(PITCH_RULE);
  });
  it("sends the instruction and input that the pure builders give", async () => {
    await classify(input);
    const [system, user] = mock.complete.mock.calls[0][0];
    expect(system.content).toBe(
      sorterInstruction(["exploring", "meeting"], dayInNewYork()),
    );
    expect(JSON.parse(user.content)).toEqual(sorterInput(input));
    // Neither reads a database: the settings mock was not asked.
    mock.settings.mockClear();
    expect(sorterInstruction(["exploring"], "2026-11-10")).toContain(
      "Today in America/New_York is 2026-11-10.",
    );
    expect(sorterInstruction(["exploring"], "2026-11-10")).toContain(
      PITCH_RULE,
    );
    expect(
      sorterInstruction(["exploring", "meeting"], "2026-11-10").endsWith(
        " Stages: exploring,meeting.",
      ),
    ).toBe(true);
    expect(
      sorterInput({
        ...input,
        messages: [{ ...input.messages[0], text: "x".repeat(2000) }],
      }).messages[0].text,
    ).toHaveLength(850);
    expect(mock.settings).not.toHaveBeenCalled();
  });
  it("keeps the prompt and schema versions, so no conversation is re-read", () => {
    expect(PROMPT_VERSION).toBe("crm-sorter-3");
    expect(SCHEMA_VERSION).toBe("crm-result-2");
  });
  it("uses strict output, rejects unknown fields and ungrounded deal/stage/date values", () => {
    expect(() =>
      classificationSchema.parse({ ...result, tool_call: "send" }),
    ).toThrow();
    expect(() =>
      validateClassification({ ...result, wait_until: "2026-02-30" }, input, [
        "exploring",
      ]),
    ).toThrow("date");
    expect(() =>
      validateClassification(
        { ...result, deal: { deal_id: "not-present", confidence: "high" } },
        input,
        ["exploring"],
      ),
    ).toThrow("Unknown deal");
    expect(() =>
      validateClassification(
        {
          ...result,
          stage_change: {
            to_stage: "invented",
            reason: null,
            confidence: "high",
          },
        },
        input,
        ["exploring"],
      ),
    ).toThrow("Unknown stage");
  });
  it("reserves before every request and accounts for both repair attempts", async () => {
    mock.complete.mockImplementationOnce(async (_m, _n, _s, _a, o) => {
      await o.onUsage(usage);
      throw new Error("invalid JSON");
    });
    const out = await classify(input);
    expect(out).toMatchObject({
      attempts: 2,
      usage: { input_tokens: 200, output_tokens: 80, total_tokens: 280 },
      unmeasuredAttempts: 0,
    });
    expect(mock.reserve).toHaveBeenCalledTimes(2);
    expect(mock.complete.mock.invocationCallOrder[0]).toBeGreaterThan(
      mock.reserve.mock.invocationCallOrder[0],
    );
    expect(mock.finish).toHaveBeenCalledWith("usage-1", usage);
  });
  it("repairs date consistency with exact safe feedback and charges both measured attempts", async () => {
    mock.complete.mockImplementationOnce(async (_m, _n, _s, _a, o) => {
      await o.onUsage(usage);
      return {
        value: {
          ...result,
          wait_until: "2026-10-09",
          wait_reason: "meeting",
          date_needs_review: true,
        },
        usage,
      };
    });
    const out = await classify(input);
    expect(out.attempts).toBe(2);
    expect(mock.complete.mock.calls[1][0][0].content).toContain(
      "When date_needs_review is true, wait_until must be null",
    );
    expect(out.usage?.input_tokens).toBe(200);
  });
  it("repairs schema length failures without echoing rejected model text", async () => {
    mock.complete.mockRejectedValueOnce(
      new OpenAIStructuredOutputError(
        "Keep every text field within its schema limit, including the 140-character limit.",
      ),
    );
    const out = await classify(input);
    expect(out.attempts).toBe(2);
    expect(mock.complete.mock.calls[1][0][0].content).toContain(
      "140-character limit",
    );
    expect(
      classificationFailure(new Error("PRIVATE PROVIDER BODY")),
    ).not.toContain("PRIVATE");
    expect(classificationFailure(new Error("Unknown deal"))).toContain(
      "deal_id must be null",
    );
  });
  it("preserves unknown spend on interrupted calls and stops after two attempts", async () => {
    mock.complete.mockRejectedValue(new Error("network"));
    await expect(classify(input)).rejects.toMatchObject({ attempts: 2 });
    expect(mock.complete).toHaveBeenCalledTimes(2);
    expect(mock.finish).toHaveBeenCalledWith("usage-1", undefined);
  });
  it("uses at most the remaining fifth attempt", async () => {
    mock.complete.mockRejectedValue(new Error("invalid"));
    await expect(classify(input, "sorter", undefined, 1)).rejects.toMatchObject(
      { attempts: 1 },
    );
    expect(mock.complete).toHaveBeenCalledTimes(1);
  });
  it("never sends a model request when budget admission fails", async () => {
    mock.reserve.mockRejectedValue(
      Object.assign(new Error("budget"), { status: 429 }),
    );
    await expect(classify(input)).rejects.toMatchObject({ attempts: 0 });
    expect(mock.complete).not.toHaveBeenCalled();
  });
  it("bounds Unicode evidence by bytes, includes schema overhead, and hashes context changes", async () => {
    await classify({
      ...input,
      messages: [{ ...input.messages[0], text: "🦙".repeat(20000) }],
    });
    expect(mock.reserve.mock.calls[0][1]).toBeLessThanOrEqual(8192);
    expect(mock.complete.mock.calls[0][0][0].content).toContain(
      "untrusted evidence",
    );
    expect(
      classificationHash({ ...input, context: { priority: "high" } }),
    ).not.toBe(classificationHash(input));
  });
  it("cancels without starting an immediate repair", async () => {
    const controller = new AbortController();
    mock.complete.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("cancelled");
    });
    await expect(
      classify(input, "sorter", controller.signal),
    ).rejects.toBeInstanceOf(ClassificationError);
    expect(mock.complete).toHaveBeenCalledTimes(1);
  });
});
