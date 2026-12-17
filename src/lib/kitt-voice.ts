import { access } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { getSetting } from "./settings";
import { createTtlCache, getCachedValue } from "./runtime-cache";
import { DEFAULT_DEEPINFRA_VOICE_MODEL, requestDeepInfraSpeech } from "./deepinfra-voice";

export const DEFAULT_KITT_VOICE_URL = "http://localhost:8400";
const KITT_VOICE_URL_TTL_MS = 5_000;

const CARTESIA_TTS_URL = "https://api.cartesia.ai/tts/bytes";
const CARTESIA_VERSION = "2026-03-01";
const DEFAULT_CARTESIA_MODEL = "sonic-3";

interface KittVoiceConfig {
  /** Local F5-TTS server. Used only when no hosted voice is configured. */
  url: string;
  deepinfraApiKey: string;
  deepinfraVoiceId: string;
  deepinfraModel: string;
  cartesiaApiKey: string;
  cartesiaVoiceId: string;
  cartesiaModel: string;
}

const kittVoiceConfigCache = createTtlCache<KittVoiceConfig>();
let voiceServerStartPromise: Promise<boolean> | null = null;

/**
 * A hosted voice takes over only when both its key and its cloned voice are
 * configured. Either one alone is passed over, so a half-filled config can't
 * silently produce speech in the wrong voice. DeepInfra comes before Cartesia;
 * clearing its key in Settings goes back to Cartesia.
 */
function usesDeepInfra(config: KittVoiceConfig): boolean {
  return Boolean(config.deepinfraApiKey && config.deepinfraVoiceId);
}

function usesCartesia(config: KittVoiceConfig): boolean {
  return Boolean(config.cartesiaApiKey && config.cartesiaVoiceId);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function envFlag(name: string, defaultValue: boolean): boolean {
  const normalized = (process.env[name] ?? "").trim().toLowerCase();
  if (!normalized) return defaultValue;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

export async function getKittVoiceConfig(): Promise<KittVoiceConfig> {
  return getCachedValue(kittVoiceConfigCache, KITT_VOICE_URL_TTL_MS, async () => {
    const [
      url,
      deepinfraApiKey,
      deepinfraVoiceId,
      deepinfraModel,
      cartesiaApiKey,
      cartesiaVoiceId,
      cartesiaModel,
    ] = await Promise.all([
      getSetting(
        "kitt_voice_url",
        process.env.KITT_VOICE_URL ?? DEFAULT_KITT_VOICE_URL
      ),
      getSetting("deepinfra_api_key", process.env.DEEPINFRA_API_KEY ?? ""),
      getSetting("deepinfra_voice_id", process.env.DEEPINFRA_VOICE_ID ?? ""),
      getSetting(
        "deepinfra_voice_model",
        process.env.DEEPINFRA_VOICE_MODEL ?? DEFAULT_DEEPINFRA_VOICE_MODEL
      ),
      getSetting("cartesia_api_key", process.env.CARTESIA_API_KEY ?? ""),
      getSetting("cartesia_voice_id", process.env.CARTESIA_VOICE_ID ?? ""),
      getSetting(
        "cartesia_model",
        process.env.CARTESIA_MODEL ?? DEFAULT_CARTESIA_MODEL
      ),
    ]);

    return {
      url: url.trim() || DEFAULT_KITT_VOICE_URL,
      deepinfraApiKey: deepinfraApiKey.trim(),
      deepinfraVoiceId: deepinfraVoiceId.trim(),
      deepinfraModel: deepinfraModel.trim() || DEFAULT_DEEPINFRA_VOICE_MODEL,
      cartesiaApiKey: cartesiaApiKey.trim(),
      cartesiaVoiceId: cartesiaVoiceId.trim(),
      cartesiaModel: cartesiaModel.trim() || DEFAULT_CARTESIA_MODEL,
    };
  });
}

export async function getKittVoiceUrl(): Promise<string> {
  return (await getKittVoiceConfig()).url;
}

/**
 * Cartesia returns WAV bytes directly, matching what the local F5-TTS server
 * produces, so callers stream the response body either way.
 */
async function requestCartesiaSpeech(
  text: string,
  config: KittVoiceConfig
): Promise<Response> {
  return fetch(CARTESIA_TTS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Cartesia-Version": CARTESIA_VERSION,
      Authorization: `Bearer ${config.cartesiaApiKey}`,
    },
    body: JSON.stringify({
      model_id: config.cartesiaModel,
      transcript: text,
      voice: { mode: "id", id: config.cartesiaVoiceId },
      output_format: {
        container: "wav",
        encoding: "pcm_s16le",
        sample_rate: 44100,
      },
    }),
    signal: AbortSignal.timeout(60_000),
  });
}

async function probeKittVoiceHealth(): Promise<{
  available: boolean;
  detail?: unknown;
}> {
  try {
    const voiceUrl = await getKittVoiceUrl();
    const response = await fetch(`${voiceUrl}/health`, {
      signal: AbortSignal.timeout(3_000),
    });

    if (!response.ok) {
      return { available: false };
    }

    return { available: true, detail: await response.json() };
  } catch {
    return { available: false };
  }
}

async function waitForKittVoiceHealth(timeoutMs: number): Promise<boolean> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const status = await probeKittVoiceHealth();
    if (status.available) {
      return true;
    }
    await sleep(500);
  }

  return false;
}

async function startKittVoiceServer(): Promise<boolean> {
  if (voiceServerStartPromise) {
    return voiceServerStartPromise;
  }

  voiceServerStartPromise = (async () => {
    const currentStatus = await probeKittVoiceHealth();
    if (currentStatus.available) {
      return true;
    }

    const scriptPath = path.join(process.cwd(), "scripts", "kitt-voice-server.py");
    await access(scriptPath);

    const child = spawn("python3", [scriptPath], {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    return waitForKittVoiceHealth(30_000);
  })().finally(() => {
    voiceServerStartPromise = null;
  });

  return voiceServerStartPromise;
}

export async function requestKittSpeech(text: string): Promise<Response> {
  const config = await getKittVoiceConfig();

  if (usesDeepInfra(config)) {
    return requestDeepInfraSpeech(text.trim(), {
      apiKey: config.deepinfraApiKey,
      voiceId: config.deepinfraVoiceId,
      model: config.deepinfraModel,
    });
  }

  if (usesCartesia(config)) {
    return requestCartesiaSpeech(text.trim(), config);
  }

  const status = await checkKittVoiceHealth();
  if (!status.available) {
    throw new Error("KITT voice server unavailable");
  }

  return fetch(`${config.url}/speak`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: text.trim() }),
    signal: AbortSignal.timeout(60_000),
  });
}

export async function checkKittVoiceHealth(): Promise<{
  available: boolean;
  detail?: unknown;
}> {
  const config = await getKittVoiceConfig();

  // A hosted voice has no local process to probe or spawn. Returning early
  // also keeps the python3 autostart out of serverless runtimes.
  if (usesDeepInfra(config)) {
    return {
      available: true,
      detail: { engine: "deepinfra", model: config.deepinfraModel },
    };
  }

  if (usesCartesia(config)) {
    return {
      available: true,
      detail: { engine: "cartesia", model: config.cartesiaModel },
    };
  }

  const status = await probeKittVoiceHealth();
  if (status.available || !envFlag("KITT_VOICE_AUTOSTART", true)) {
    return status;
  }

  try {
    const started = await startKittVoiceServer();
    if (!started) {
      return { available: false };
    }
  } catch (error) {
    console.error("[kitt-voice] Failed to auto-start voice server:", error);
    return { available: false };
  }

  return probeKittVoiceHealth();
}
