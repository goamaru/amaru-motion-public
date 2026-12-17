import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
const { getSetting, fetchMock } = vi.hoisted(() => ({ getSetting: vi.fn(), fetchMock: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting }));
import { assertOpenAIConfigured, checkOpenAIHealth, completeOpenAIStructured, MAX_OPENAI_TOOL_ROUNDS, streamOpenAIText } from "@/lib/openai-responses";
const messages = [{ role: "user" as const, content: "Show my tasks" }];
const tools = [{ type: "function" as const, name: "list_tasks", description: "List tasks", parameters: { type: "object" }, strict: false as const }];
const usage = { input_tokens: 100, output_tokens: 10, total_tokens: 110 };
const message = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const call = (id = "call-1", name = "list_tasks") => ({ type: "function_call", call_id: id, name, arguments: "{}" });
const completed = (output: unknown[]) => ({ type: "response.completed", response: { status: "completed", output, usage } });
function sse(events: unknown[], fragment = 11) {
  const bytes = new TextEncoder().encode(events.map((event) => `event: test\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(""));
  return new Response(new ReadableStream({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += fragment) controller.enqueue(bytes.slice(offset, offset + fragment));
    controller.close();
  } }));
}
async function collect(stream: ReadableStream<string>) {
  const reader = stream.getReader(); let text = "";
  while (true) { const part = await reader.read(); if (part.done) return text; text += part.value; }
}
const requestBody = (index = 0) => JSON.parse(fetchMock.mock.calls[index][1].body);
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("fetch", fetchMock);
  getSetting.mockImplementation(async (key: string, fallback: string) => key === "openai_api_key" ? "test-key" : fallback);
});
afterEach(() => vi.unstubAllGlobals());
describe("Luna Responses transport", () => {
  it.each([
    ["openai_api_key", "  "],
    ["openai_model", "unsupported-model"],
    ["openai_reasoning_effort", "unsupported-effort"],
  ])("identifies invalid %s without a provider request or secret disclosure", async (setting, value) => {
    getSetting.mockImplementation(async (key: string, fallback: string) =>
      key === setting ? value : key === "openai_api_key" ? "PRIVATE_KEY" : fallback);
    const error = await assertOpenAIConfigured().catch(error => error);
    expect(error).toMatchObject({ code: "AI_CONFIGURATION_ERROR" });
    expect(error.message).not.toContain("PRIVATE_KEY");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("checks configuration without probing the provider or returning credentials", async () => {
    await expect(assertOpenAIConfigured()).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("streams fragmented UTF-8/CRLF without persisting provider state", async () => {
    fetchMock.mockResolvedValue(sse([{ type: "response.output_text.delta", delta: "Hello 🌎" }, completed([message("Hello 🌎")])], 1));
    expect(await collect(await streamOpenAIText(messages))).toBe("Hello 🌎");
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/responses");
    expect(requestBody()).toMatchObject({ model: "gpt-6-luna", store: false, reasoning: { effort: "low" }, max_output_tokens: 4096, input: messages });
    expect(requestBody()).not.toHaveProperty("temperature"); expect(requestBody()).not.toHaveProperty("tools");
  });
  it("preserves reasoning and call IDs when returning tool results", async () => {
    const reasoning = { type: "reasoning", id: "rs-1", summary: [], encrypted_content: "opaque-content" };
    const executeTool = vi.fn(async () => ({ success: true })); const onUsage = vi.fn();
    fetchMock.mockResolvedValueOnce(sse([completed([reasoning, call()])])).mockResolvedValueOnce(sse([completed([message("Done")])]));
    expect(await collect(await streamOpenAIText(messages, { tools, executeTool, onUsage }))).toBe("Done");
    expect(executeTool).toHaveBeenCalledExactlyOnceWith("list_tasks", "{}");
    expect(requestBody(1).input).toEqual([...messages, reasoning, call(), { type: "function_call_output", call_id: "call-1", output: '{"success":true}' }]);
    expect(onUsage).toHaveBeenCalledTimes(2); expect(onUsage).toHaveBeenCalledWith(usage);
    expect(requestBody(1).parallel_tool_calls).toBe(false);
  });
  it.each(["response.incomplete", "response.failed", "error"])("does not execute partial tools on %s", async (type) => {
    const executeTool = vi.fn();
    fetchMock.mockResolvedValue(sse([{ type: "response.output_item.done", item: call() }, { type, response: { status: "incomplete", output: [call()] } }]));
    await expect(collect(await streamOpenAIText(messages, { tools, executeTool }))).rejects.toThrow("did not complete");
    expect(executeTool).not.toHaveBeenCalled();
  });
  it("rejects EOF without completion even after text", async () => {
    fetchMock.mockResolvedValue(sse([{ type: "response.output_text.delta", delta: "Partial" }]));
    await expect(collect(await streamOpenAIText(messages))).rejects.toThrow("interrupted");
  });
  it("rejects malformed stream data", async () => {
    fetchMock.mockResolvedValue(new Response("data: broken\n\n"));
    await expect(collect(await streamOpenAIText(messages))).rejects.toThrow("malformed");
  });
  it("does not execute unregistered tools", async () => {
    const executeTool = vi.fn(); fetchMock.mockResolvedValue(sse([completed([call("a", "send_email")])]));
    await expect(collect(await streamOpenAIText(messages, { tools, executeTool }))).rejects.toThrow("invalid");
    expect(executeTool).not.toHaveBeenCalled();
  });
  it("does not execute a repeated call ID twice", async () => {
    const executeTool = vi.fn(async () => ({})); fetchMock.mockImplementation(async () => sse([completed([call()])]));
    await expect(collect(await streamOpenAIText(messages, { tools, executeTool }))).rejects.toThrow("repeated");
    expect(executeTool).toHaveBeenCalledTimes(1);
  });
  it("bounds rounds and requests a final tool-free answer", async () => {
    const executeTool = vi.fn(async () => ({}));
    for (let i = 0; i < MAX_OPENAI_TOOL_ROUNDS; i++) fetchMock.mockResolvedValueOnce(sse([completed([call(`call-${i}`)])]));
    fetchMock.mockResolvedValueOnce(sse([completed([message("Finished")])]));
    expect(await collect(await streamOpenAIText(messages, { tools, executeTool }))).toBe("Finished");
    expect(fetchMock).toHaveBeenCalledTimes(MAX_OPENAI_TOOL_ROUNDS + 1);
    expect(requestBody(MAX_OPENAI_TOOL_ROUNDS).tool_choice).toBe("none");
  });
  it("rejects calls returned despite tool_choice:none", async () => {
    const executeTool = vi.fn(async () => ({}));
    for (let i = 0; i <= MAX_OPENAI_TOOL_ROUNDS; i++) fetchMock.mockResolvedValueOnce(sse([completed([call(`call-${i}`)])]));
    await expect(collect(await streamOpenAIText(messages, { tools, executeTool }))).rejects.toThrow("limit");
    expect(executeTool).toHaveBeenCalledTimes(MAX_OPENAI_TOOL_ROUNDS);
  });
  it("rejects extra calls before executing any", async () => {
    const executeTool = vi.fn(); fetchMock.mockResolvedValue(sse([completed([call("a"), call("b")])]));
    await expect(collect(await streamOpenAIText(messages, { tools, executeTool }))).rejects.toThrow("limit");
    expect(executeTool).not.toHaveBeenCalled();
  });
  it("bounds UTF-8 request bytes before network access", async () => {
    await expect(streamOpenAIText([{ role: "user", content: "🌎".repeat(50_000) }])).rejects.toThrow("too large");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([401, 403, 429, 500])("sanitizes HTTP %s without retry", async (status) => {
    fetchMock.mockResolvedValue(new Response("PRIVATE EMAIL AND CREDENTIAL", { status }));
    await expect(streamOpenAIText(messages)).rejects.toThrow(`(${status})`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("rejects unapproved model and missing key before fetching", async () => {
    getSetting.mockImplementation(async (key: string, fallback: string) => key === "openai_model" ? "other-model" : key === "openai_api_key" ? "key" : fallback);
    await expect(streamOpenAIText(messages)).rejects.toThrow("supports gpt-6-luna");
    getSetting.mockImplementation(async (_key: string, fallback: string) => fallback);
    await expect(streamOpenAIText(messages)).rejects.toThrow("API key"); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("stops before network access when cancelled", async () => {
    const abort = new AbortController(); abort.abort();
    await expect(streamOpenAIText(messages, { signal: abort.signal })).rejects.toThrow(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("aborts upstream when the reader cancels", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    fetchMock.mockResolvedValue(new Response(new ReadableStream({ start(controller) { source = controller; } })));
    const reader = (await streamOpenAIText(messages)).getReader();
    source.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"Hello"}\n\n'));
    expect((await reader.read()).value).toBe("Hello"); await reader.cancel();
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true); source.close();
  });
  it("reports model access without claiming generation success", async () => {
    fetchMock.mockResolvedValue(new Response("{}"));
    expect(await checkOpenAIHealth()).toEqual({ available: true, detail: expect.stringContaining("generation has not been tested") });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/models/gpt-6-luna");
  });
});
describe("tool-free structured CRM adapter", () => {
  const schema = z.strictObject({ summary: z.string().max(20), needs_reply: z.boolean() });
  it("scopes medium effort to one structured call without changing KITT or later calls", async () => {
    const value = { summary: "Wants a call", needs_reply: true };
    const response = () => Response.json({ status: "completed", output: [message(JSON.stringify(value))], usage });
    fetchMock.mockImplementation(response);
    await completeOpenAIStructured(messages, "crm_test", schema, undefined, { reasoningEffort: "medium" });
    await completeOpenAIStructured(messages, "crm_summary", schema);
    expect(requestBody(0).reasoning).toEqual({ effort: "medium" });
    expect(requestBody(1).reasoning).toEqual({ effort: "low" });
    fetchMock.mockResolvedValueOnce(sse([completed([message("Hello")])]));
    await collect(await streamOpenAIText(messages));
    expect(requestBody(2).reasoning).toEqual({ effort: "low" });
  });
  it("lets a structured call ask for up to 16,384 output tokens", async () => {
    const value = { summary: "Wants a call", needs_reply: true };
    fetchMock.mockImplementation(() => Response.json({ status: "completed", output: [message(JSON.stringify(value))], usage }));
    await completeOpenAIStructured(messages, "crm_test", schema, undefined, { maxOutputTokens: 12_000 });
    expect(requestBody(0).max_output_tokens).toBe(12_000);
    await completeOpenAIStructured(messages, "crm_test", schema, undefined, { maxOutputTokens: 100_000 });
    expect(requestBody(1).max_output_tokens).toBe(16_384);
    await completeOpenAIStructured(messages, "crm_test", schema);
    expect(requestBody(2).max_output_tokens).toBe(4096);
  });
  it("rejects an invalid effort before making a provider request", async () => {
    await expect(completeOpenAIStructured(messages, "crm_test", schema, undefined, {
      reasoningEffort: "unsupported" as "medium",
    })).rejects.toThrow("must be low or medium");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("accounts for incomplete generations and reports the output limit without returning partial content", async () => {
    const onUsage = vi.fn();
    fetchMock.mockResolvedValue(Response.json({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message("PRIVATE PARTIAL OUTPUT")], usage }));
    const error = await completeOpenAIStructured(messages, "crm_test", schema, undefined, { onUsage, reasoningEffort: "medium" }).catch(e => e);
    expect(error.code).toBe("AI_OUTPUT_LIMIT");
    expect(error.message).not.toContain("PRIVATE");
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(usage);
  });
  it("sends a strict schema, validates output, and returns usage", async () => {
    const value = { summary: "Wants a call", needs_reply: true };
    fetchMock.mockResolvedValue(Response.json({ status: "completed", output: [message(JSON.stringify(value))], usage }));
    expect(await completeOpenAIStructured(messages, "crm_test", schema)).toEqual({ value, usage });
    expect(requestBody().text.format).toMatchObject({ type: "json_schema", strict: true, name: "crm_test" });
    expect(requestBody()).not.toHaveProperty("tools");
  });
  it.each(["not json", '{"summary":"Fine","needs_reply":"yes"}', '{"summary":"Fine","needs_reply":true,"send_email":true}'])('rejects invalid output %s', async (text) => {
    fetchMock.mockResolvedValue(Response.json({ status: "completed", output: [message(text)], usage }));
    await expect(completeOpenAIStructured(messages, "crm_test", schema)).rejects.toThrow("valid structured result");
  });
  it("reports safe schema limits without rejected text or unknown field names", async () => {
    const secret = "PRIVATE_SOURCE_EXCERPT_".repeat(3);
    fetchMock.mockResolvedValue(Response.json({ status: "completed", output: [message(JSON.stringify({ summary: secret, needs_reply: true, PRIVATE_FIELD: "PRIVATE_VALUE" }))], usage }));
    const error = await completeOpenAIStructured(messages, "crm_test", schema).catch(e => e);
    expect(error.code).toBe("AI_INVALID_STRUCTURED_OUTPUT");
    expect(error.repairHint).toContain("20-character limit");
    expect(error.repairHint).toContain("Do not add fields");
    expect(error.message).not.toContain("PRIVATE");
  });
  it("never accepts refusal content as a schema result", async () => {
    fetchMock.mockResolvedValue(Response.json({ status: "completed", output: [{
      type: "message", content: [{ type: "refusal", refusal: '{"summary":"Fine","needs_reply":false}' }],
    }] }));
    await expect(completeOpenAIStructured(messages, "crm_test", schema)).rejects.toThrow("declined");
  });
  it("sanitizes malformed structured response bodies", async () => {
    fetchMock.mockResolvedValue(new Response("PRIVATE CONTENT"));
    await expect(completeOpenAIStructured(messages, "crm_test", schema)).rejects.toThrow("unreadable structured response");
  });
  it("rejects incomplete structured output", async () => {
    fetchMock.mockResolvedValue(Response.json({ status: "incomplete", output: [message('{}')] }));
    await expect(completeOpenAIStructured(messages, "crm_test", schema)).rejects.toThrow("did not complete");
  });
});
