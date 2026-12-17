// KITT's hosted voice on DeepInfra: Chatterbox, cloned from a short reference
// clip. Kept free of settings and the database, so the one-time setup script
// (scripts/kitt-voice-deepinfra.mjs) uses these same calls.

export const DEEPINFRA_API_URL = "https://api.deepinfra.com/v1";
export const DEFAULT_DEEPINFRA_VOICE_MODEL = "ResembleAI/chatterbox-turbo";

// Chatterbox stops after about 40 seconds of speech, so text is spoken in
// parts of whole sentences, about 25 seconds each, side by side. DeepInfra
// takes at most 5,000 characters a request, and KITT says no more in one go.
const MAX_PART_CHARS = 400;
const MAX_SPOKEN_CHARS = 5_000;

export interface DeepInfraVoice {
  apiKey: string;
  /** A voice made on DeepInfra from the reference clip (createDeepInfraVoice). */
  voiceId: string;
  model: string;
}

/** What a reply from the inference API holds, of what KITT reads. */
interface DeepInfraSpeechReply {
  audio?: unknown;
}

/** A WAV file's two parts that matter: how the samples are laid out, and the samples. */
interface WavFile {
  format: Uint8Array;
  data: Uint8Array;
}

/**
 * KITT saying `text`, as WAV bytes. The inference API answers JSON with the
 * audio inside it, so each part is unwrapped and the parts joined into the
 * same audio/wav response the other voices give. A refusal from DeepInfra is
 * handed back as it is, so the speak route can report its status.
 */
export async function requestDeepInfraSpeech(
  text: string,
  voice: DeepInfraVoice,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const texts = speechParts(text);
  if (!texts.length) return new Response("There's nothing to say", { status: 400 });

  const parts = await Promise.all(texts.map((part) => speakPart(part, voice, fetchImpl)));
  const failed = parts.find((part): part is Response => part instanceof Response);
  if (failed) return failed;
  const wav = joinWavs(parts as WavFile[]);
  if (!wav) return new Response("DeepInfra's audio parts don't share one format", { status: 502 });
  return new Response(wav, { headers: { "Content-Type": "audio/wav" } });
}

/** One part of KITT's speech: its WAV file, or why there is none. */
async function speakPart(
  text: string,
  voice: DeepInfraVoice,
  fetchImpl: typeof fetch,
): Promise<WavFile | Response> {
  const res = await fetchImpl(`${DEEPINFRA_API_URL}/inference/${voice.model}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${voice.apiKey}`,
    },
    body: JSON.stringify({ text, voice_id: voice.voiceId, response_format: "wav" }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return res;

  let reply: DeepInfraSpeechReply | null;
  try {
    reply = (await res.json()) as DeepInfraSpeechReply | null;
  } catch (error) {
    // Running out of time while the answer downloads is still a timeout (504).
    const name = (error as { name?: unknown } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw error;
    return new Response("DeepInfra's answer wasn't JSON", { status: 502 });
  }
  if (typeof reply?.audio !== "string") {
    return new Response("DeepInfra answered with no audio", { status: 502 });
  }
  const bytes = decodeAudio(reply.audio);
  const wav = readWav(bytes);
  // A broken or empty file would reach the browser as a sound that never plays.
  if (!wav?.data.length) {
    return new Response(`DeepInfra's audio isn't a WAV file with sound (${bytes.length} bytes)`, {
      status: 502,
    });
  }
  return wav;
}

/**
 * The text KITT says, in parts of whole sentences no longer than
 * MAX_PART_CHARS, up to MAX_SPOKEN_CHARS in all. A sentence too long for one
 * part is split at spaces.
 */
function speechParts(text: string): string[] {
  const pieces = text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .flatMap((sentence) => (sentence.length <= MAX_PART_CHARS ? [sentence] : atSpaces(sentence)));

  const parts: string[] = [];
  for (const piece of pieces) {
    const last = parts.at(-1);
    if (last !== undefined && last.length + 1 + piece.length <= MAX_PART_CHARS) {
      parts[parts.length - 1] = `${last} ${piece}`;
    } else {
      parts.push(piece);
    }
  }

  const spoken: string[] = [];
  let length = 0;
  for (const part of parts) {
    if (length + part.length > MAX_SPOKEN_CHARS) break;
    spoken.push(part);
    length += part.length;
  }
  return spoken;
}

/** A sentence too long for one part, in pieces ending at spaces where it has them. */
function atSpaces(sentence: string): string[] {
  const pieces: string[] = [];
  let rest = sentence;
  while (rest.length > MAX_PART_CHARS) {
    const space = rest.lastIndexOf(" ", MAX_PART_CHARS);
    const end = space > 0 ? space : MAX_PART_CHARS;
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/** The bytes in "data:audio/wav;base64,…", or in bare base64. */
function decodeAudio(value: string): Uint8Array {
  const base64 = value.startsWith("data:") ? value.slice(value.indexOf(",") + 1) : value;
  return new Uint8Array(Buffer.from(base64, "base64"));
}

const fourCC = (bytes: Uint8Array, at: number) =>
  String.fromCharCode(...bytes.subarray(at, at + 4));

/** The format and samples of a RIFF/WAVE file, or null if it isn't one. */
function readWav(bytes: Uint8Array): WavFile | null {
  if (bytes.length < 12 || fourCC(bytes, 0) !== "RIFF" || fourCC(bytes, 8) !== "WAVE") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format: Uint8Array | undefined;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = fourCC(bytes, at);
    const size = view.getUint32(at + 4, true);
    // A size past the end of the file (as a streamed WAV may give) stops there.
    const body = bytes.subarray(at + 8, Math.min(at + 8 + size, bytes.length));
    if (id === "fmt ") format = body;
    if (id === "data") return format ? { format, data: body } : null;
    at += 8 + size + (size % 2); // Chunks are padded to an even length.
  }
  return null;
}

/** One WAV file with every part's samples in order, or null if their formats differ. */
function joinWavs(parts: WavFile[]): Uint8Array<ArrayBuffer> | null {
  const [first] = parts;
  if (!first) return null;
  const sameFormat = (format: Uint8Array) =>
    format.length === first.format.length && format.every((byte, i) => byte === first.format[i]);
  if (!parts.every((part) => sameFormat(part.format))) return null;

  const dataLength = parts.reduce((sum, part) => sum + part.data.length, 0);
  const out = new Uint8Array(20 + first.format.length + 8 + dataLength);
  const view = new DataView(out.buffer);
  const write = (at: number, id: string) => {
    for (let i = 0; i < 4; i += 1) out[at + i] = id.charCodeAt(i);
  };
  write(0, "RIFF");
  view.setUint32(4, out.length - 8, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, first.format.length, true);
  out.set(first.format, 20);
  let at = 20 + first.format.length;
  write(at, "data");
  view.setUint32(at + 4, dataLength, true);
  at += 8;
  for (const part of parts) {
    out.set(part.data, at);
    at += part.data.length;
  }
  return out;
}

/**
 * Makes a voice on DeepInfra from a reference clip and answers its id. The API
 * reference calls the clip's form field `files` and its curl example `audio`,
 * so when DeepInfra says the form lacks `audio`, it goes once more that way.
 */
export async function createDeepInfraVoice(
  voice: { apiKey: string; name: string; description: string; clip: Blob; fileName: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const upload = (field: "files" | "audio") => {
    const form = new FormData();
    form.append("name", voice.name);
    form.append("description", voice.description);
    form.append(field, voice.clip, voice.fileName);
    return fetchImpl(`${DEEPINFRA_API_URL}/voices/add`, {
      method: "POST",
      headers: { Authorization: `Bearer ${voice.apiKey}` },
      body: form,
    });
  };

  let res = await upload("files");
  let body = await res.text();
  if (res.status === 422 && asksFor(body, "audio")) {
    res = await upload("audio");
    body = await res.text();
  }
  if (!res.ok) throw new Error(`DeepInfra refused the voice (${res.status}): ${body.slice(0, 300)}`);

  let voiceId: unknown;
  try {
    voiceId = (JSON.parse(body) as { voice_id?: unknown } | null)?.voice_id;
  } catch {
    throw new Error(`DeepInfra's answer to the new voice wasn't JSON: ${body.slice(0, 300)}`);
  }
  if (typeof voiceId !== "string" || !voiceId) {
    throw new Error(`DeepInfra made no voice id: ${body.slice(0, 300)}`);
  }
  return voiceId;
}

/** Whether a 422 from DeepInfra (FastAPI's validation errors) names `field`. */
function asksFor(body: string, field: string): boolean {
  try {
    const { detail } = JSON.parse(body) as { detail?: unknown };
    return (
      Array.isArray(detail) &&
      detail.some((error: { loc?: unknown }) => Array.isArray(error?.loc) && error.loc.includes(field))
    );
  } catch {
    return false;
  }
}
