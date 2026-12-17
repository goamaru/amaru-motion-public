export interface AssistantChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

function extractTextChunk(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";

  const record = payload as {
    choices?: Array<{
      delta?: { content?: string };
      message?: { content?: string | null };
    }>;
    output_text?: string;
  };

  if (typeof record.output_text === "string") {
    return record.output_text;
  }

  const choice = record.choices?.[0];
  if (!choice) return "";

  if (typeof choice.delta?.content === "string") {
    return choice.delta.content;
  }

  if (typeof choice.message?.content === "string") {
    return choice.message.content;
  }

  return "";
}

function flushSseBuffer(
  buffer: string,
  controller: ReadableStreamDefaultController<string>,
  flushAll: boolean
): string {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const remainder = flushAll ? "" : (lines.pop() ?? "");

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;

    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;

    try {
      const text = extractTextChunk(JSON.parse(data));
      if (text) controller.enqueue(text);
    } catch {
      // Ignore malformed frames and continue streaming.
    }
  }

  return remainder;
}

export function createTextStreamFromOpenAICompatibleSSE(
  body: ReadableStream<Uint8Array>
): ReadableStream<string> {
  return new ReadableStream<string>({
    async start(controller) {
      const reader = body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          buffer = flushSseBuffer(buffer, controller, false);
        }

        buffer += decoder.decode();
        flushSseBuffer(buffer, controller, true);
        controller.close();
      } catch (error) {
        controller.error(error);
      } finally {
        reader.releaseLock();
      }
    },
  });
}
