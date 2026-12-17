import { describe, expect, it, vi } from "vitest";
import { createDeepInfraVoice, requestDeepInfraSpeech } from "@/lib/deepinfra-voice";

/**
 * A complete WAV file, built byte by byte: a RIFF header, a 16-byte "fmt "
 * chunk (PCM, mono, 24 kHz, 16-bit) and a "data" chunk holding `samples`.
 */
function wav(samples: number[]): Uint8Array<ArrayBuffer> {
  const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff];
  return new Uint8Array([
    ...[0x52, 0x49, 0x46, 0x46], ...le32(36 + samples.length), ...[0x57, 0x41, 0x56, 0x45],
    ...[0x66, 0x6d, 0x74, 0x20], ...le32(16),
    0x01, 0x00, 0x01, 0x00, ...le32(24000), ...le32(48000), 0x02, 0x00, 0x10, 0x00,
    ...[0x64, 0x61, 0x74, 0x61], ...le32(samples.length), ...samples,
  ]);
}
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const bytesOf = async (res: Response) => [...new Uint8Array(await res.arrayBuffer())];

const VOICE = { apiKey: "key-123", voiceId: "voice-abc", model: "ResembleAI/chatterbox-turbo" };

/** A reply from DeepInfra's inference API, with every field of its TextToSpeechOut schema. */
function speechReply(audio: string | null, status = "succeeded") {
  return Response.json({
    audio,
    input_character_length: 13,
    output_format: "wav",
    words: [],
    request_id: "req-1",
    inference_status: {
      status,
      runtime_ms: 812,
      cost: 0.000013,
      tokens_generated: 0,
      tokens_input: 0,
      output_length: 1,
    },
  });
}

/** A sentence of exactly `length` characters, ending in a full stop. */
const sentence = (letter: string, length: number) => `${letter.repeat(length - 1)}.`;

describe("requestDeepInfraSpeech", () => {
  it("asks DeepInfra's inference API for WAV, in KITT's voice", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      speechReply(`data:audio/wav;base64,${base64(wav([1, 2]))}`),
    );

    await requestDeepInfraSpeech("Good morning.", VOICE, fetchImpl);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.deepinfra.com/v1/inference/ResembleAI/chatterbox-turbo");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer key-123",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      text: "Good morning.",
      voice_id: "voice-abc",
      response_format: "wav",
    });
  });

  it("answers with the WAV bytes inside DeepInfra's reply", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      speechReply(`data:audio/wav;base64,${base64(wav([1, 2]))}`),
    );

    const res = await requestDeepInfraSpeech("Good morning.", VOICE, fetchImpl);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(await bytesOf(res)).toEqual([...wav([1, 2])]);
  });

  it("also reads audio sent as bare base64", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => speechReply(base64(wav([1, 2]))));

    const res = await requestDeepInfraSpeech("Good morning.", VOICE, fetchImpl);

    expect(await bytesOf(res)).toEqual([...wav([1, 2])]);
  });

  /* Chatterbox stops after about 40 seconds of speech, and DeepInfra takes at
     most 5,000 characters, so a briefing goes in parts of whole sentences. */
  it("speaks long text in parts of whole sentences and joins them into one WAV", async () => {
    const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((letter) => sentence(letter, 150));
    let part = 0;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      part += 1;
      return speechReply(base64(wav([part, part])));
    });

    const res = await requestDeepInfraSpeech([a, b, c, d, e].join(" "), VOICE, fetchImpl);

    expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).text)).toEqual([
      `${a} ${b}`,
      `${c} ${d}`,
      e,
    ]);
    expect(res.status).toBe(200);
    expect(await bytesOf(res)).toEqual([...wav([1, 1, 2, 2, 3, 3])]);
  });

  it("splits a sentence too long for one part at a space, losing no words", async () => {
    const long = `${Array.from({ length: 90 }, (_, i) => `word${String(i).padStart(5, "0")}`).join(" ")}.`;
    const fetchImpl = vi.fn<typeof fetch>(async () => speechReply(base64(wav([1, 2]))));

    await requestDeepInfraSpeech(long, VOICE, fetchImpl);

    const parts = fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).text as string);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((text) => text.length <= 400)).toBe(true);
    expect(parts.join(" ")).toBe(long);
  });

  it("stops at DeepInfra's 5,000-character limit, at the end of a sentence", async () => {
    const sentences = Array.from({ length: 40 }, () => sentence("x", 150));
    const fetchImpl = vi.fn<typeof fetch>(async () => speechReply(base64(wav([1, 2]))));

    await requestDeepInfraSpeech(sentences.join(" "), VOICE, fetchImpl);

    // Two 150-character sentences make a 301-character part; 16 parts come to
    // 4,816 characters, and a 17th would pass 5,000.
    const parts = fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).text);
    expect(parts).toHaveLength(16);
    expect(parts.join(" ")).toBe(sentences.slice(0, 32).join(" "));
  });

  it("hands back DeepInfra's refusal as it is, so the speak route can report it", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ detail: { error: "Insufficient balance" } }, { status: 402 }),
    );

    const res = await requestDeepInfraSpeech("Good morning.", VOICE, fetchImpl);

    expect(res.status).toBe(402);
    expect(await res.text()).toContain("Insufficient balance");
  });

  it.each([
    ["a failed inference with no audio", () => speechReply(null, "failed")],
    ["an answer that isn't JSON", () => new Response("<html>Bad gateway</html>", { status: 200 })],
    ["an answer of JSON null", () => Response.json(null)],
    ["audio that isn't a WAV file", () => speechReply(base64(new TextEncoder().encode("https://example.com/kitt.wav")))],
    ["a WAV file with no sound in it", () => speechReply(base64(wav([])))],
  ])("fails instead of playing silence on %s", async (_case, reply) => {
    const res = await requestDeepInfraSpeech(
      "Good morning.",
      VOICE,
      vi.fn<typeof fetch>(async () => reply()),
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(502);
  });

  it("lets a timeout through as a timeout, so the speak route answers 504", async () => {
    const stalled = new ReadableStream({
      start(controller) {
        controller.error(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      },
    });
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(stalled, { status: 200 }));

    await expect(requestDeepInfraSpeech("Good morning.", VOICE, fetchImpl)).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });
});

/** DeepInfra's answer to a new voice: the Voice object in its API reference. */
const NEW_VOICE = {
  user_id: "gh:10000000",
  voice_id: "abcd1234abcd1234abcd",
  name: "KITT",
  description: "KITT's voice",
  created_at: 1723851387,
  updated_at: 1723851387,
};

const SETUP = {
  apiKey: "key-123",
  name: "KITT",
  description: "KITT's voice",
  clip: new Blob([wav([1, 2])], { type: "audio/wav" }),
  fileName: "kitt-ref-10s.wav",
};

describe("createDeepInfraVoice", () => {
  it("uploads the clip with its name and answers the new voice's id", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(NEW_VOICE));

    expect(await createDeepInfraVoice(SETUP, fetchImpl)).toBe("abcd1234abcd1234abcd");

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.deepinfra.com/v1/voices/add");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ Authorization: "Bearer key-123" });
    const form = init?.body as FormData;
    expect(form.get("name")).toBe("KITT");
    expect(form.get("description")).toBe("KITT's voice");
    const file = form.get("files") as File;
    expect(file.name).toBe("kitt-ref-10s.wav");
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([...wav([1, 2])]);
  });

  it("sends the clip again as `audio` when DeepInfra asks for that field", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { detail: [{ type: "missing", loc: ["body", "audio"], msg: "Field required", input: null }] },
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(Response.json(NEW_VOICE));

    expect(await createDeepInfraVoice(SETUP, fetchImpl)).toBe("abcd1234abcd1234abcd");

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const retry = fetchImpl.mock.calls[1][1]?.body as FormData;
    expect((retry.get("audio") as File).name).toBe("kitt-ref-10s.wav");
    expect(retry.get("files")).toBeNull();
  });

  it("doesn't upload again for an invalid form about something else, and says why", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json(
        { detail: [{ type: "value_error", loc: ["body", "files", 0], msg: "Audio is too long", input: null }] },
        { status: 422 },
      ),
    );

    await expect(createDeepInfraVoice(SETUP, fetchImpl)).rejects.toThrow(/422.*Audio is too long/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops at a refused key and says why, without uploading again", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ detail: "Invalid API key" }, { status: 401 }),
    );

    await expect(createDeepInfraVoice(SETUP, fetchImpl)).rejects.toThrow(/401.*Invalid API key/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("says so when DeepInfra's answer to a new voice isn't JSON", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("<html>Bad gateway</html>"));

    await expect(createDeepInfraVoice(SETUP, fetchImpl)).rejects.toThrow(/wasn't JSON/);
  });
});
