#!/usr/bin/env node
// One-time setup for KITT's DeepInfra voice. Makes the voice on DeepInfra from
// a reference clip, has it say a test line, and prints the voice ID to paste
// into Motion's Settings (AI & Agent) along with the API key.
//
//   node scripts/kitt-voice-deepinfra.mjs ~/Desktop/Archive/kitt-ref-10s.wav
//
// It asks for the DeepInfra API key with the typing hidden, or reads
// DEEPINFRA_API_KEY. The key is never printed or saved.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The voice calls are the app's own, which Node loads straight from
// TypeScript. It warns that package.json names no module type; that warning
// is noise here (and "fixing" package.json would break the app), so it alone
// is hidden.
const showWarning = process.listeners("warning");
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.code === "MODULE_TYPELESS_PACKAGE_JSON") return;
  for (const listener of showWarning) listener(warning);
});
const { DEFAULT_DEEPINFRA_VOICE_MODEL, createDeepInfraVoice, requestDeepInfraSpeech } =
  await import("../src/lib/deepinfra-voice.ts");

const TEST_LINE = "Hello. This is KITT. My voice is working.";
const CLIP_TYPES = { ".wav": "audio/wav", ".mp3": "audio/mpeg" };

/** Reads one line from the terminal without showing what is typed or pasted. */
function askHidden(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    return Promise.reject(
      new Error("Set DEEPINFRA_API_KEY, or run this in a terminal so it can ask for the key."),
    );
  }
  return new Promise((resolve, reject) => {
    let answer = "";
    // Arrow keys and paste markers arrive as escape sequences, which are no
    // part of a key: ESC "[" … up to a final byte, or ESC "O" and one more.
    let escape = "";
    const stop = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        const code = char.charCodeAt(0);
        if (escape === "csi") {
          if (code >= 0x40 && code <= 0x7e) escape = "";
          continue;
        }
        if (escape) {
          escape = escape === "esc" && char === "[" ? "csi" : escape === "esc" && char === "O" ? "ss3" : "";
          continue;
        }
        if (code === 0x1b) escape = "esc";
        else if (char === "\r" || char === "\n") return stop(), resolve(answer);
        else if (char === "\u0003") return stop(), reject(new Error("Stopped."));
        else if (char === "\u007f" || char === "\b") answer = answer.slice(0, -1);
        else if (code >= 0x20) answer += char;
      }
    };
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
    stdin.resume();
  });
}

async function main() {
  const clipPath = process.argv[2];
  if (!clipPath) {
    throw new Error("Usage: node scripts/kitt-voice-deepinfra.mjs <reference clip, .wav or .mp3>");
  }
  const type = CLIP_TYPES[path.extname(clipPath).toLowerCase()];
  if (!type) throw new Error("The reference clip must be a .wav or .mp3 file.");
  const clip = await readFile(clipPath);

  const apiKey = (
    process.env.DEEPINFRA_API_KEY || (await askHidden("DeepInfra API key (typing stays hidden): "))
  ).trim();
  if (!apiKey) throw new Error("No API key given.");

  const fileName = path.basename(clipPath);
  console.log(`Making KITT's voice from ${fileName}…`);
  const voiceId = await createDeepInfraVoice({
    apiKey,
    name: "KITT",
    description: `KITT's voice for Amaru Motion, made from ${fileName}`,
    clip: new Blob([clip], { type }),
    fileName,
  });

  console.log("Asking it to say a test line…");
  const speech = await requestDeepInfraSpeech(TEST_LINE, {
    apiKey,
    voiceId,
    model: DEFAULT_DEEPINFRA_VOICE_MODEL,
  });
  if (!speech.ok) {
    const reason = (await speech.text()).slice(0, 300);
    throw new Error(
      `The voice was made (ID ${voiceId}), but the test line failed (${speech.status}): ${reason}`,
    );
  }
  const testFile = path.join(path.dirname(path.resolve(clipPath)), "kitt-deepinfra-test.wav");
  await writeFile(testFile, Buffer.from(await speech.arrayBuffer()));

  // If DeepInfra spoke for a voice ID it doesn't have, a deleted voice would
  // leave KITT talking in a stock voice with no error. Ask once and say.
  console.log("Checking that DeepInfra refuses a voice it doesn't have…");
  const unknown = await requestDeepInfraSpeech("Hello.", {
    apiKey,
    voiceId: "no-such-voice-for-kitt",
    model: DEFAULT_DEEPINFRA_VOICE_MODEL,
  });
  const unknownNote = unknown.ok
    ? "Careful: DeepInfra spoke for a made-up voice ID, in a stock voice. If KITT's\n  voice is ever deleted there, KITT would sound different without an error."
    : `DeepInfra refuses a voice ID it doesn't have (${unknown.status}), as it should.`;

  console.log(`
KITT's DeepInfra voice is ready.
  Voice ID:  ${voiceId}
  Test line: ${testFile}
             (listen with: afplay "${testFile}")
  ${unknownNote}

Next, in Motion, open Settings → AI & Agent, paste your API key into
"DeepInfra API Key" and the voice ID into "DeepInfra Voice ID", and save.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
