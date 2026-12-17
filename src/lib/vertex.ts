import { google } from "googleapis";
import { getSetting } from "@/lib/settings";
import { createTtlCache, getCachedValue } from "@/lib/runtime-cache";
import {
  createTextStreamFromOpenAICompatibleSSE,
  type AssistantChatMessage,
} from "@/lib/openai-sse";

/**
 * Vertex AI as an assistant backend — Gemma served by Google itself.
 *
 * Chosen for the trust boundary, not the model: the emails this app drafts
 * already live in Gmail, so inference at Google adds no new party to the
 * data path (the OpenRouter route, by contrast, transits whichever provider
 * wins the routing auction). The wire protocol is Vertex's OpenAI-compatible
 * `openapi` endpoint, so the existing SSE parser is reused unchanged.
 *
 * Auth is the one real difference from the other backends: Vertex takes no
 * static API key. Tokens are minted from a service account (JSON in the
 * GOOGLE_VERTEX_CREDENTIALS env var — falls back to Application Default
 * Credentials for local dev) and live ~1 hour; they are cached for 50
 * minutes so a draft never pays the mint round-trip twice.
 */

export interface VertexConfig {
  projectId: string;
  region: string;
  model: string;
}

/** getSetting falls back to VERTEX_PROJECT_ID / VERTEX_REGION / VERTEX_MODEL env vars. */
export async function getVertexConfig(): Promise<VertexConfig> {
  const [projectId, region, model] = await Promise.all([
    getSetting("vertex_project_id", ""),
    getSetting("vertex_region", "us-central1"),
    getSetting("vertex_model", "google/gemma-4-26b-a4b-it-maas"),
  ]);

  return {
    projectId: projectId.trim(),
    region: region.trim() || "us-central1",
    model: model.trim() || "google/gemma-4-26b-a4b-it-maas",
  };
}

const TOKEN_TTL_MS = 50 * 60 * 1000;
const tokenCache = createTtlCache<string>();

function readServiceAccountCredentials(): Record<string, unknown> | null {
  const raw = (
    process.env.GOOGLE_VERTEX_CREDENTIALS ??
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ??
    ""
  ).trim();
  if (!raw) return null;

  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error(
      "GOOGLE_VERTEX_CREDENTIALS is set but is not valid JSON. Paste the service account key file's contents verbatim."
    );
  }
}

export async function getVertexAccessToken(): Promise<string> {
  return getCachedValue(tokenCache, TOKEN_TTL_MS, async () => {
    const credentials = readServiceAccountCredentials();
    const auth = new google.auth.GoogleAuth({
      ...(credentials ? { credentials } : {}),
      scopes: ["https://www.googleapis.com/auth/cloud-platform"],
    });
    const token = await auth.getAccessToken();
    if (!token) {
      throw new Error(
        "Vertex auth returned no access token. Check the service account key and its Vertex AI User role."
      );
    }
    return token;
  });
}

export function vertexChatCompletionsUrl(config: VertexConfig): string {
  return `https://${config.region}-aiplatform.googleapis.com/v1/projects/${config.projectId}/locations/${config.region}/endpoints/openapi/chat/completions`;
}

export async function streamVertexChat(
  messages: AssistantChatMessage[],
  options: { temperature?: number } = {}
): Promise<ReadableStream<string>> {
  const config = await getVertexConfig();
  if (!config.projectId) {
    throw new Error(
      "Vertex backend is selected, but vertex_project_id is not set (Settings, or the VERTEX_PROJECT_ID env var)."
    );
  }

  const token = await getVertexAccessToken();
  const response = await fetch(vertexChatCompletionsUrl(config), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      messages,
      stream: true,
      ...(options.temperature === undefined
        ? {}
        : { temperature: options.temperature }),
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok || !response.body) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `Vertex error (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  return createTextStreamFromOpenAICompatibleSSE(response.body);
}

export async function checkVertexHealth(): Promise<{
  available: boolean;
  detail: string;
}> {
  const config = await getVertexConfig();
  if (!config.projectId) {
    return {
      available: false,
      detail: "vertex_project_id is not configured",
    };
  }

  try {
    await getVertexAccessToken();
    return {
      available: true,
      detail: `Vertex ready (${config.model} @ ${config.region})`,
    };
  } catch (error) {
    return {
      available: false,
      detail:
        error instanceof Error ? error.message : "Vertex auth failed",
    };
  }
}
