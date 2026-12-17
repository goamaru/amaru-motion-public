import { streamOpenAIText, checkOpenAIHealth } from "./openai-responses";
import { chatCompletionStream, checkMlxHealth } from "./mlx";
import { checkVertexHealth, streamVertexChat } from "./vertex";
import {
  createTextStreamFromOpenAICompatibleSSE,
  type AssistantChatMessage,
} from "./openai-sse";
import { getAssistantConfig, type AssistantBackend } from "./assistant-config";
import { isHostedMotion } from "./hosted-assistant-settings";

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

async function streamOpenClawChat(
  messages: AssistantChatMessage[],
  config: Awaited<ReturnType<typeof getAssistantConfig>>,
  temperature?: number
): Promise<ReadableStream<string>> {
  if (!config.sidecarUrl) {
    throw new Error(
      "OpenClaw sidecar is selected, but assistant_sidecar_url is not configured"
    );
  }

  const response = await fetch(
    `${trimTrailingSlash(config.sidecarUrl)}/v1/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-openclaw-agent-id": "main",
        ...(config.sidecarApiKey
          ? { Authorization: `Bearer ${config.sidecarApiKey}` }
          : {}),
      },
      body: JSON.stringify({
        model: config.sidecarModel,
        messages,
        stream: true,
        ...(temperature === undefined ? {} : { temperature }),
      }),
      signal: AbortSignal.timeout(120_000),
    }
  );

  if (!response.ok || !response.body) {
    const errorText = await response.text();
    throw new Error(
      `OpenClaw sidecar error (${response.status}): ${errorText.slice(0, 200)}`
    );
  }

  return createTextStreamFromOpenAICompatibleSSE(response.body);
}

interface StreamAssistantTextOptions {
  disableOpenClawFallback?: boolean;
  /**
   * Sampling temperature. Omit to use the backend default (0.7). Callers that
   * need the model to hold a consistent voice — email drafting — pass a lower
   * value; open-ended chat should leave this alone.
   */
  temperature?: number;
}

export async function streamAssistantText(
  messages: AssistantChatMessage[],
  options: StreamAssistantTextOptions = {}
): Promise<ReadableStream<string>> {
  const config = await getAssistantConfig();

  if (config.backend === "openai") {
    // An explicit provider choice never forwards prompts to another provider.
    return streamOpenAIText(messages);
  }

  if (config.backend === "vertex") {
    try {
      return await streamVertexChat(messages, {
        temperature: options.temperature,
      });
    } catch (error) {
      // The option name predates Vertex; it means "no fallback" generally.
      if (options.disableOpenClawFallback || isHostedMotion()) {
        throw error;
      }
      console.warn(
        "[assistant-provider] Vertex unavailable, falling back to the MLX-configured endpoint:",
        error
      );
      return chatCompletionStream(messages, { temperature: options.temperature });
    }
  }

  if (config.backend === "openclaw") {
    try {
      return await streamOpenClawChat(messages, config, options.temperature);
    } catch (error) {
      if (options.disableOpenClawFallback || isHostedMotion()) {
        throw error;
      }

      console.warn(
        "[assistant-provider] OpenClaw unavailable, falling back to MLX:",
        error
      );
      return chatCompletionStream(messages, { temperature: options.temperature });
    }
  }

  return chatCompletionStream(messages, { temperature: options.temperature });
}

export async function completeAssistantText(
  messages: AssistantChatMessage[],
  options: StreamAssistantTextOptions = {}
): Promise<string> {
  const stream = await streamAssistantText(messages, options);
  const reader = stream.getReader();
  let result = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    result += value;
  }

  if (!result.trim()) throw new Error("Assistant returned an empty response");
  return result.trim();
}

export async function checkAssistantHealth(): Promise<{
  available: boolean;
  backend: AssistantBackend;
  detail: string;
}> {
  const config = await getAssistantConfig();

  if (config.backend === "openai") {
    return { ...(await checkOpenAIHealth()), backend: "openai" };
  }

  if (config.backend === "mlx") {
    const status = await checkMlxHealth();
    return {
      available: status.available && !status.error,
      backend: "mlx",
      detail: status.error ?? `MLX model: ${status.model}`,
    };
  }

  if (config.backend === "vertex") {
    const status = await checkVertexHealth();
    return { available: status.available, backend: "vertex", detail: status.detail };
  }

  if (!config.sidecarUrl) {
    return {
      available: false,
      backend: "openclaw",
      detail: "assistant_sidecar_url is not configured",
    };
  }

  try {
    const response = await fetch(`${trimTrailingSlash(config.sidecarUrl)}/v1/models`, {
      headers: config.sidecarApiKey
        ? { Authorization: `Bearer ${config.sidecarApiKey}` }
        : undefined,
      signal: AbortSignal.timeout(3_000),
    });

    if (!response.ok) {
      return {
        available: false,
        backend: "openclaw",
        detail: `Sidecar health check failed (${response.status})`,
      };
    }

    const data = (await response.json()) as { data?: Array<{ id: string }> };
    const modelIds = data.data?.map((entry) => entry.id).filter(Boolean) ?? [];

    return {
      available: true,
      backend: "openclaw",
      detail: modelIds.length
        ? `OpenClaw sidecar ready (${modelIds.join(", ")})`
        : "OpenClaw sidecar ready",
    };
  } catch {
    if (isHostedMotion()) return { available: false, backend: "openclaw", detail: "Cannot connect to OpenClaw sidecar" };
    const mlxStatus = await checkMlxHealth();
    if (mlxStatus.available && !mlxStatus.error) {
      return {
        available: true,
        backend: "openclaw",
        detail: `OpenClaw sidecar unavailable; falling back to MLX (${mlxStatus.model})`,
      };
    }

    return {
      available: false,
      backend: "openclaw",
      detail: "Cannot connect to OpenClaw sidecar",
    };
  }
}
