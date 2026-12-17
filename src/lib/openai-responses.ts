import { z } from "zod";
import { getSetting } from "./settings";
import type { AssistantChatMessage } from "./openai-sse";

const ENDPOINT = "https://api.openai.com/v1/responses";
export const OPENAI_MODEL = "gpt-6-luna";
export const MAX_OPENAI_TOOL_ROUNDS = 5;
export const MAX_STRUCTURED_OUTPUT_TOKENS = 16_384;
const MAX_INPUT_BYTES = 160_000;
const MAX_FRAME_CHARS = 1_000_000;
const TURN_TIMEOUT_MS = 120_000;

type Item = Record<string, unknown>;
export interface OpenAITool {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict: false;
}
export interface OpenAIUsage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}
export type StructuredReasoningEffort = "low" | "medium";
interface OpenAIOptions {
  signal?: AbortSignal;
  tools?: OpenAITool[];
  executeTool?: (name: string, argumentsJson: string) => Promise<unknown>;
  beforeRequest?: (inputBound:number,outputBound:number) => Promise<void>;
  onUsage?: (usage?: OpenAIUsage) => void | Promise<void>;
}

export class OpenAIConfigurationError extends Error {
  readonly code = "AI_CONFIGURATION_ERROR";
}
/** A request OpenAI didn't answer: it refused it with an HTTP status, it
 * couldn't be reached, or it ran out of time. The message is unchanged; the
 * fields say which, so a caller never has to read the message to tell. */
export class OpenAIRequestError extends Error {
  constructor(
    message: string,
    readonly reason: "http" | "network" | "timeout",
    readonly httpStatus?: number,
  ) {
    super(message);
  }
}

async function getConfig() {
  const [apiKey, model, effort] = await Promise.all([
    getSetting("openai_api_key", ""),
    getSetting("openai_model", OPENAI_MODEL),
    getSetting("openai_reasoning_effort", "low"),
  ]);
  if (!apiKey.trim()) throw new OpenAIConfigurationError("Set the OpenAI API key in Settings before using KITT with Luna.");
  if (model.trim() !== OPENAI_MODEL) throw new OpenAIConfigurationError("This OpenAI connection supports gpt-6-luna. Check the OpenAI model setting.");
  if (!["none", "low"].includes(effort.trim())) throw new OpenAIConfigurationError("OpenAI reasoning effort must be none or low.");
  return { apiKey: apiKey.trim(), model: OPENAI_MODEL, reasoning: { effort: effort.trim() } };
}

/** Local configuration only: no provider request and no credential returned. */
export async function assertOpenAIConfigured(): Promise<void> {
  await getConfig();
}

type Config = Awaited<ReturnType<typeof getConfig>>;

async function request(config: Config, body: Item, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted();
  const payload = JSON.stringify({
    model: config.model,
    reasoning: config.reasoning,
    store: false,
    max_output_tokens: 4096,
    ...body,
  });
  if (Buffer.byteLength(payload, "utf8") > MAX_INPUT_BYTES) {
    throw new Error("KITT's context is too large for this request. Start a shorter conversation.");
  }
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
      body: payload,
      signal,
      redirect: "error",
    });
  } catch {
    throw signal.aborted
      ? new OpenAIRequestError("KITT's request was cancelled or timed out.", "timeout")
      : new OpenAIRequestError("Could not reach OpenAI. Try again later.", "network");
  }
  if (!response.ok) {
    // Provider bodies can contain request excerpts. Do not log or return them.
    await response.body?.cancel();
    const detail = response.status === 401 || response.status === 403
      ? "Check the OpenAI key and model access."
      : response.status === 429 ? "OpenAI's rate or usage limit was reached." : "Try again later.";
    throw new OpenAIRequestError(`OpenAI request failed (${response.status}). ${detail}`, "http", response.status);
  }
  return response;
}

const completedSchema = z.object({
  status: z.literal("completed"),
  output: z.array(z.record(z.string(), z.unknown())),
  usage: z.object({
    input_tokens: z.number().nonnegative(),
    output_tokens: z.number().nonnegative(),
    total_tokens: z.number().nonnegative(),
  }).optional(),
});

function completedResponse(value: unknown) {
  const parsed = completedSchema.safeParse(value);
  if (!parsed.success) throw new Error("OpenAI did not complete this response. No pending tool calls were executed.");
  return parsed.data;
}

/** Read complete SSE frames across arbitrary byte/chunk boundaries. EOF is not success. */
async function readTurn(response: Response, onText: (text: string) => void) {
  if (!response.body) throw new Error("OpenAI returned no response stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal: ReturnType<typeof completedResponse> | undefined;
  function frame(raw: string) {
    const data = raw.split("\n").filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") return;
    let event: Item;
    try { event = JSON.parse(data); } catch { throw new Error("OpenAI returned a malformed stream."); }
    if (!event || typeof event !== "object") throw new Error("OpenAI returned a malformed stream.");
    if (event.type === "error" || event.type === "response.failed" || event.type === "response.incomplete") {
      throw new Error("OpenAI did not complete this response. No pending tool calls were executed.");
    }
    if ((event.type === "response.output_text.delta" || event.type === "response.refusal.delta") && typeof event.delta === "string") {
      onText(event.delta);
    }
    if (event.type === "response.completed") terminal = completedResponse(event.response);
  }
  try {
    while (!terminal) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const next = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (next.length > MAX_FRAME_CHARS) throw new Error("OpenAI returned an oversized stream frame.");
        frame(next);
        if (terminal) break;
      }
      if (buffer.length > MAX_FRAME_CHARS) throw new Error("OpenAI returned an oversized stream frame.");
      if (done) {
        if (buffer.trim()) frame(buffer);
        break;
      }
    }
    if (!terminal) throw new Error("OpenAI's response was interrupted. The turn was not saved.");
    return terminal;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function outputText(output: Item[]): string {
  return output.filter((item) => item.type === "message").flatMap((item) =>
    Array.isArray(item.content) ? item.content as Item[] : []
  ).map((part) => part.type === "output_text" ? String(part.text ?? "") : part.type === "refusal" ? String(part.refusal ?? "") : "").join("");
}

/** Stateless Responses loop. Only completed, allowlisted function calls can execute. */
export async function streamOpenAIText(
  messages: AssistantChatMessage[], options: OpenAIOptions = {}
): Promise<ReadableStream<string>> {
  const config = await getConfig();
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(TURN_TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]);
  const input: Item[] = messages.map((message) => ({ ...message }));
  const tools = options.tools ?? [];
  const allowed = new Set(tools.map((tool) => tool.name));
  const seenCalls = new Set<string>();
  let cancelled = false;
  const next = async (round: number) => {
    const body={input,stream:true,...(tools.length?{tools,parallel_tool_calls:false,tool_choice:round<MAX_OPENAI_TOOL_ROUNDS?"auto":"none"}:{})};
    const bound=Buffer.byteLength(JSON.stringify({model:config.model,reasoning:config.reasoning,store:false,max_output_tokens:4096,...body}),"utf8");
    if(bound>MAX_INPUT_BYTES)throw new Error("KITT's context is too large. Start a new session.");
    await options.beforeRequest?.(bound,4096);
    try{return await request(config,body,signal);}catch(error){await options.onUsage?.();throw error;}
  };
  // Surface configuration and first-request failures before sending HTTP 200.
  let response = await next(0);
  return new ReadableStream<string>({
    async start(controller) {
      try {
        for (let round = 0; round <= MAX_OPENAI_TOOL_ROUNDS; round++) {
          let text = "";
          const result = await readTurn(response, (delta) => {
            signal.throwIfAborted();
            text += delta;
            controller.enqueue(delta);
          });
          signal.throwIfAborted();
          await options.onUsage?.(result.usage);
          const calls = result.output.filter((item) => item.type === "function_call");
          if (!calls.length) {
            if (!text) {
              text = outputText(result.output);
              if (text) controller.enqueue(text);
            }
            if (!text.trim()) throw new Error("OpenAI returned an empty response.");
            controller.close();
            return;
          }
          if (round === MAX_OPENAI_TOOL_ROUNDS || calls.length !== 1) {
            throw new Error("KITT reached its tool-call limit. No additional actions were taken.");
          }
          const call = calls[0];
          if (typeof call.call_id !== "string" || !call.call_id || seenCalls.has(call.call_id)
            || typeof call.name !== "string" || !allowed.has(call.name)
            || typeof call.arguments !== "string" || !options.executeTool) {
            throw new Error("KITT returned an invalid or repeated tool call. No additional actions were taken.");
          }
          seenCalls.add(call.call_id);
          signal.throwIfAborted();
          const resultValue = await options.executeTool(call.name, call.arguments);
          signal.throwIfAborted();
          // Preserve reasoning items (including encrypted_content) and call IDs.
          input.push(...result.output, { type: "function_call_output", call_id: call.call_id, output: JSON.stringify(resultValue) });
          if (text) controller.enqueue("\n\n");
          response = await next(round + 1);
        }
      } catch (error) {
        await options.onUsage?.();
        abort.abort();
        if (!cancelled) controller.error(error);
      }
    },
    async cancel() { cancelled = true; abort.abort(); await options.onUsage?.(); },
  });
}

/** Safe validation feedback: no provider text, rejected values, or source excerpts. */
export class OpenAIStructuredOutputError extends Error {
  readonly code = "AI_INVALID_STRUCTURED_OUTPUT";
  constructor(readonly repairHint: string) {
    super(`OpenAI did not return a valid structured result. ${repairHint}`);
  }
}
export class OpenAIOutputLimitError extends Error {
  readonly code = "AI_OUTPUT_LIMIT";
  constructor() {
    super("OpenAI did not complete the response within the configured output token limit. Review the token allowance before retrying.");
  }
}
function structuredRepairHint(error: unknown): string {
  if (!(error instanceof z.ZodError)) return "Return one complete JSON object matching the schema.";
  const hints = error.issues.map(issue => {
    if (issue.code === "too_big" && issue.origin === "string") return `Keep every text field within its schema limit, including the ${issue.maximum}-character limit.`;
    if (issue.code === "too_big" && issue.origin === "array") return `Keep every array within its schema limit, including the ${issue.maximum}-item limit.`;
    if (issue.code === "unrecognized_keys") return "Do not add fields outside the schema.";
    return "Use exactly the schema field types, allowed values, and formats.";
  });
  return [...new Set(hints)].slice(0, 3).join(" ");
}

/** Tool-free, schema-validated entry point for the CRM sorter/test drive. */
export async function completeOpenAIStructured<T>(
  messages: AssistantChatMessage[], name: string, schema: z.ZodType<T>, signal?: AbortSignal,
  options: { maxOutputTokens?: number; reasoningEffort?: StructuredReasoningEffort; onUsage?: (usage?: OpenAIUsage) => Promise<void> } = {}
): Promise<{ value: T; usage?: OpenAIUsage }> {
  // An explicit structured-task override must not change KITT's shared setting.
  if (options.reasoningEffort !== undefined && !["low", "medium"].includes(options.reasoningEffort)) {
    throw new Error("Structured reasoning effort must be low or medium.");
  }
  const config = await getConfig();
  const turn = AbortSignal.any([AbortSignal.timeout(TURN_TIMEOUT_MS), ...(signal ? [signal] : [])]);
  const response = await request(config, {
    input: messages,
    ...(options.reasoningEffort ? { reasoning: { effort: options.reasoningEffort } } : {}),
    max_output_tokens: Math.min(Math.max(options.maxOutputTokens ?? 4096,512),MAX_STRUCTURED_OUTPUT_TOKENS),
    text: { format: { type: "json_schema", name, strict: true, schema: z.toJSONSchema(schema) } },
  }, turn);
  let payload: unknown;
  try { payload = await response.json(); } catch {
    // Out of time while the answer was still arriving is a timeout too.
    throw turn.aborted
      ? new OpenAIRequestError("KITT's request was cancelled or timed out.", "timeout")
      : new Error("OpenAI returned an unreadable structured response.");
  }
  // Incomplete generations still cost tokens. Record their measured usage
  // before rejecting the result; never accept partial JSON as a classification.
  if (payload && typeof payload === "object") {
    const envelope = payload as Item;
    if (envelope.status !== "completed") {
      const usage = completedSchema.shape.usage.safeParse(envelope.usage);
      await options.onUsage?.(usage.success ? usage.data : undefined);
      if (envelope.status === "incomplete"
        && envelope.incomplete_details && typeof envelope.incomplete_details === "object"
        && (envelope.incomplete_details as Item).reason === "max_output_tokens") {
        throw new OpenAIOutputLimitError();
      }
    }
  }
  const result = completedResponse(payload);
  await options.onUsage?.(result.usage);
  const refused = result.output.some((item) => item.type === "message"
    && Array.isArray(item.content)
    && item.content.some((part) => part?.type === "refusal"));
  if (refused) throw new Error("OpenAI declined the structured request. No CRM changes were applied.");
  const text = outputText(result.output);
  try {
    return { value: schema.parse(JSON.parse(text)), usage: result.usage };
  } catch (error) {
    throw new OpenAIStructuredOutputError(structuredRepairHint(error));
  }
}

export async function checkOpenAIHealth(): Promise<{ available: boolean; detail: string }> {
  try {
    const config = await getConfig();
    const response = await fetch(`https://api.openai.com/v1/models/${config.model}`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(3_000), redirect: "error",
    });
    await response.body?.cancel();
    return { available: response.ok, detail: response.ok
      ? "GPT-6 Luna model access confirmed; generation has not been tested."
      : `OpenAI model access check failed (${response.status}).` };
  } catch (error) {
    return { available: false, detail: error instanceof Error ? error.message : "Cannot reach OpenAI." };
  }
}
