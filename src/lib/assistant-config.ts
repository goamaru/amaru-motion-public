import { getSetting } from "./settings";
import { createTtlCache, getCachedValue } from "./runtime-cache";
import { isHostedMotion } from "./hosted-assistant-settings";

export type AssistantBackend = "mlx" | "openclaw" | "vertex" | "openai";

export interface AssistantConfig {
  backend: AssistantBackend;
  sidecarUrl: string;
  sidecarModel: string;
  sidecarApiKey: string;
  memoryEnabled: boolean;
  voiceControlEnabled: boolean;
}

const ASSISTANT_CONFIG_TTL_MS = 5_000;
const assistantConfigCache = createTtlCache<AssistantConfig>();

function parseBooleanSetting(value: string, defaultValue: boolean): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return defaultValue;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

export async function getAssistantConfig(): Promise<AssistantConfig> {
  return getCachedValue(assistantConfigCache, ASSISTANT_CONFIG_TTL_MS, async () => {
    const backendValue = (
      await getSetting("assistant_backend", process.env.ASSISTANT_BACKEND ?? "openai")
    )
      .trim()
      .toLowerCase();

    const backend: AssistantBackend =
      backendValue === "openai"
        ? "openai"
        : backendValue === "vertex"
        ? "vertex"
        : backendValue === "openclaw" ||
            backendValue === "sidecar" ||
            backendValue === "openclaw-sidecar"
          ? "openclaw"
          : "mlx";

    if (isHostedMotion() && backend === "mlx" && backendValue !== "claude") {
      throw new Error("Hosted Motion requires a hosted assistant provider. Select openai for KITT; MLX is local-only.");
    }

    const [
      sidecarUrl,
      sidecarModel,
      sidecarApiKey,
      memorySetting,
      voiceControlSetting,
    ] = await Promise.all([
      getSetting("assistant_sidecar_url", process.env.ASSISTANT_SIDECAR_URL ?? ""),
      getSetting("assistant_sidecar_model", process.env.ASSISTANT_SIDECAR_MODEL ?? "openclaw"),
      getSetting("assistant_sidecar_api_key", process.env.ASSISTANT_SIDECAR_API_KEY ?? ""),
      getSetting("assistant_memory_enabled", process.env.ASSISTANT_MEMORY_ENABLED ?? "true"),
      getSetting(
        "assistant_voice_control_enabled",
        process.env.ASSISTANT_VOICE_CONTROL_ENABLED ?? "false"
      ),
    ]);

    return {
      backend,
      sidecarUrl: sidecarUrl.trim(),
      sidecarModel: sidecarModel.trim() || "openclaw",
      sidecarApiKey: sidecarApiKey.trim(),
      memoryEnabled: parseBooleanSetting(memorySetting, true),
      voiceControlEnabled: parseBooleanSetting(voiceControlSetting, false),
    };
  });
}
