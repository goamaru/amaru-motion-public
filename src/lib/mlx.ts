import { getSetting } from "./settings";
import { isHostedMotion } from "./hosted-assistant-settings";
import { createTextStreamFromOpenAICompatibleSSE } from "./openai-sse";

// Timeouts: 30s for non-streaming (tool calls), 120s for streaming (long responses)
const TIMEOUT_NON_STREAMING_MS = 30_000;
const TIMEOUT_STREAMING_MS = 120_000;
const DEFAULT_MLX_BASE_URL = "http://localhost:8080/v1";
const DEFAULT_MLX_MODEL = "mlx-community/Qwen2.5-7B-Instruct-4bit";

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatCompletionChoice {
  message: {
    role: string;
    content: string | null;
    tool_calls?: ToolCall[];
  };
  finish_reason: string;
}

interface ChatCompletionResponse {
  id: string;
  choices: ChatCompletionChoice[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export type { ToolCall, ChatMessage };

type MlxConfig = {
  baseUrl: string;
  model: string;
  /** Bearer token for hosted OpenAI-compatible providers. Empty for local servers. */
  apiKey: string;
};

/**
 * Request headers for the OpenAI-compatible endpoint. The Authorization header
 * is only sent when a key is configured, so local servers (mlx_lm, OMLX) that
 * reject unknown auth keep working unchanged.
 */
function buildHeaders(apiKey: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

function isLegacyLocalMlxUrl(baseUrl: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1):8080\/v1\/?$/i.test(baseUrl);
}

async function discoverOmlxConfig(configured: MlxConfig): Promise<MlxConfig> {
  const discoveredBaseUrl = "http://127.0.0.1:8000/v1";
  try {
    const response = await fetch(`${discoveredBaseUrl}/models`, {
      signal: AbortSignal.timeout(1_000),
    });
    if (!response.ok) return configured;
    const data = (await response.json()) as { data?: Array<{ id?: string }> };
    const discoveredModel = data.data?.find((entry) => entry.id)?.id;
    return discoveredModel
      ? { baseUrl: discoveredBaseUrl, model: discoveredModel, apiKey: configured.apiKey }
      : configured;
  } catch {
    return configured;
  }
}

async function getMlxConfig(probeLegacyEndpoint = true): Promise<MlxConfig> {
  if (isHostedMotion()) throw new Error("MLX is local-only. Hosted Motion uses its selected hosted provider.");
  const [baseUrl, model, apiKey] = await Promise.all([
    getSetting("mlx_base_url", process.env.MLX_BASE_URL ?? DEFAULT_MLX_BASE_URL),
    getSetting("mlx_model", process.env.MLX_MODEL ?? DEFAULT_MLX_MODEL),
    getSetting("mlx_api_key", process.env.MLX_API_KEY ?? ""),
  ]);

  const configured = {
    baseUrl: baseUrl.trim() || DEFAULT_MLX_BASE_URL,
    model: model.trim() || DEFAULT_MLX_MODEL,
    apiKey: apiKey.trim(),
  };

  // Motion originally launched mlx_lm on :8080. The current local OMLX app
  // advertises the same OpenAI API on :8000. If the saved legacy endpoint is
  // down, discover the live local server and use the model it actually exposes.
  if (!probeLegacyEndpoint || !isLegacyLocalMlxUrl(configured.baseUrl)) {
    return configured;
  }

  try {
    const configuredHealth = await fetch(`${configured.baseUrl.replace(/\/$/, "")}/models`, {
      signal: AbortSignal.timeout(1_000),
    });
    if (configuredHealth.ok) return configured;
  } catch {
    // Probe the current OMLX default below.
  }

  return discoverOmlxConfig(configured);
}

/**
 * Send a chat completion request to the MLX server (OpenAI-compatible API).
 */
export async function chatCompletion(
  messages: ChatMessage[],
  options: {
    temperature?: number;
    maxTokens?: number;
    stream?: false;
  } = {}
): Promise<string> {
  const { baseUrl, model, apiKey } = await getMlxConfig();

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: buildHeaders(apiKey),
    body: JSON.stringify({
      model,
      messages,
      temperature: options.temperature ?? 0.7,
      max_tokens: options.maxTokens ?? 2048,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(TIMEOUT_NON_STREAMING_MS),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`MLX API error (${response.status}): ${errorText.slice(0, 200)}`);
  }

  const data: ChatCompletionResponse = await response.json();
  const content = data.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error("MLX returned empty response");
  }

  return content;
}

/**
 * Stream a chat completion response from the MLX server.
 * Returns a ReadableStream of text chunks.
 */
export async function chatCompletionStream(
  messages: ChatMessage[],
  options: { temperature?: number } = {}
): Promise<ReadableStream<string>> {
  const { baseUrl, model, apiKey } = await getMlxConfig();

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: buildHeaders(apiKey),
    body: JSON.stringify({
      model,
      messages,
      temperature: options.temperature ?? 0.7,
      max_tokens: 4096,
      stream: true,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(TIMEOUT_STREAMING_MS),
  });

  if (!response.ok || !response.body) {
    const errorText = await response.text();
    throw new Error(`MLX stream error (${response.status}): ${errorText.slice(0, 200)}`);
  }

  return createTextStreamFromOpenAICompatibleSSE(response.body);
}

/**
 * Non-streaming completion with tool-calling support.
 * Returns either text content or tool calls for the caller to execute.
 */
export async function chatCompletionWithTools(
  messages: Array<{ role: string; content: string | null; tool_call_id?: string; name?: string }>,
  tools?: Array<{ type: string; function: { name: string; description: string; parameters: object } }>
): Promise<{
  content: string | null;
  toolCalls: ToolCall[] | null;
  finishReason: string;
}> {
  const { baseUrl, model, apiKey } = await getMlxConfig();
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.7,
    max_tokens: 4096,
    stream: false,
    chat_template_kwargs: { enable_thinking: false },
  };

  if (tools && tools.length > 0) {
    body.tools = tools;
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: buildHeaders(apiKey),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_NON_STREAMING_MS),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`MLX API error (${response.status}): ${errorText.slice(0, 200)}`);
  }

  const data: ChatCompletionResponse = await response.json();
  const choice = data.choices?.[0];

  if (!choice) {
    throw new Error("MLX returned no choices");
  }

  return {
    content: choice.message.content,
    toolCalls: choice.message.tool_calls ?? null,
    finishReason: choice.finish_reason,
  };
}

/**
 * Check if the MLX server is running and the configured model is available.
 * Uses the OpenAI-compatible /v1/models endpoint served by mlx_lm.server.
 */
export async function checkMlxHealth(): Promise<{
  available: boolean;
  model: string;
  error?: string;
}> {
  let { baseUrl, model, apiKey } = await getMlxConfig(false);
  try {
    let response = await fetch(`${baseUrl}/models`, {
      headers: buildHeaders(apiKey),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok && isLegacyLocalMlxUrl(baseUrl)) {
      const discovered = await discoverOmlxConfig({ baseUrl, model, apiKey });
      baseUrl = discovered.baseUrl;
      model = discovered.model;
      apiKey = discovered.apiKey;
      response = await fetch(`${baseUrl}/models`, {
        headers: buildHeaders(apiKey),
        signal: AbortSignal.timeout(3000),
      });
    }
    if (!response.ok) {
      return { available: false, model, error: "MLX server not responding" };
    }
    const data = (await response.json()) as { data?: Array<{ id: string }> };
    const ids = data.data?.map((m) => m.id).filter(Boolean) ?? [];
    const hasModel = ids.some((id) => id === model || id.includes(model));
    return {
      available: true,
      model,
      error: hasModel
        ? undefined
        : `Model "${model}" not loaded. Available: ${ids.join(", ") || "none"}`,
    };
  } catch {
    if (isLegacyLocalMlxUrl(baseUrl)) {
      const discovered = await discoverOmlxConfig({ baseUrl, model, apiKey });
      if (discovered.baseUrl !== baseUrl) {
        return { available: true, model: discovered.model };
      }
    }
    return { available: false, model, error: "Cannot connect to MLX server" };
  }
}
