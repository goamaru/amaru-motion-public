import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting }));

const fetchMock = vi.fn<typeof fetch>();

/** A complete WAV: RIFF header, 16-byte "fmt " chunk (PCM mono 24 kHz 16-bit), two samples. */
const WAV = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x26, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
  0x66, 0x6d, 0x74, 0x20, 0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0xc0, 0x5d, 0x00, 0x00, 0x80, 0xbb, 0x00, 0x00, 0x02, 0x00, 0x10, 0x00,
  0x64, 0x61, 0x74, 0x61, 0x02, 0x00, 0x00, 0x00, 0x01, 0x02,
]);

/** Saved settings, as getSetting reads them: a blank value falls back to the default it is given. */
function savedSettings(values: Record<string, string>) {
  getSetting.mockImplementation(async (key: string, fallback = "") => values[key] || fallback);
}

/** kitt-voice keeps its config for a few seconds, so each test loads it fresh. */
async function loadKittVoice() {
  vi.resetModules();
  return import("@/lib/kitt-voice");
}

const BOTH_HOSTED = {
  deepinfra_api_key: "key-di",
  deepinfra_voice_id: "voice-di",
  cartesia_api_key: "key-c",
  cartesia_voice_id: "voice-c",
};

beforeEach(() => {
  getSetting.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) =>
    String(input).startsWith("https://api.deepinfra.com/")
      ? Response.json({
          audio: `data:audio/wav;base64,${Buffer.from(WAV).toString("base64")}`,
          output_format: "wav",
        })
      : new Response(WAV, { headers: { "Content-Type": "audio/wav" } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  for (const name of [
    "DEEPINFRA_API_KEY",
    "DEEPINFRA_VOICE_ID",
    "DEEPINFRA_VOICE_MODEL",
    "CARTESIA_API_KEY",
    "CARTESIA_VOICE_ID",
    "CARTESIA_MODEL",
    "KITT_VOICE_URL",
  ]) {
    vi.stubEnv(name, "");
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("KITT's voice", () => {
  it("speaks through DeepInfra when its key and voice are set, even with Cartesia set too", async () => {
    savedSettings(BOTH_HOSTED);
    const { requestKittSpeech } = await loadKittVoice();

    const res = await requestKittSpeech("  Hello.  ");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.deepinfra.com/v1/inference/ResembleAI/chatterbox-turbo");
    expect(JSON.parse(String(init?.body))).toMatchObject({ text: "Hello.", voice_id: "voice-di" });
    expect(res.headers.get("content-type")).toBe("audio/wav");
  });

  it("uses the DeepInfra model saved in Settings", async () => {
    savedSettings({ ...BOTH_HOSTED, deepinfra_voice_model: "ResembleAI/chatterbox" });
    const { requestKittSpeech } = await loadKittVoice();

    await requestKittSpeech("Hello.");

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://api.deepinfra.com/v1/inference/ResembleAI/chatterbox",
    );
  });

  it.each([
    ["a key but no voice", { deepinfra_voice_id: "" }],
    ["a voice but no key", { deepinfra_api_key: "" }],
  ])("stays on Cartesia while DeepInfra has %s", async (_case, missing) => {
    savedSettings({ ...BOTH_HOSTED, ...missing });
    const { requestKittSpeech } = await loadKittVoice();

    await requestKittSpeech("Hello.");

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.cartesia.ai/tts/bytes",
    ]);
  });

  it("reports DeepInfra as KITT's voice without probing a local server", async () => {
    savedSettings(BOTH_HOSTED);
    const { checkKittVoiceHealth } = await loadKittVoice();

    expect(await checkKittVoiceHealth()).toEqual({
      available: true,
      detail: { engine: "deepinfra", model: "ResembleAI/chatterbox-turbo" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
