/**
 * Cold-pitch dry run. NOT part of `npm test` or the Postgres runner: it sends
 * each invented first email in pitch-dry-run-samples.ts to the real model,
 * costs tokens, and is not deterministic. It runs only when both are set:
 *
 *   OPENAI_API_KEY=sk-... PITCH_DRY_RUN=1 npm run pitch:dry-run
 *
 * Without them every case is skipped. It makes no database call: the key comes
 * from OPENAI_API_KEY (as getSetting falls back to it), and any database
 * access throws. Each sample goes through the same call `classify` makes: the
 * real instruction (sorterInstruction, with the default stages), the input as
 * classify cuts it (sorterInput: each email kept to 850 characters), the real
 * classificationSchema, gpt-6-luna at the sorter's effort, through
 * completeOpenAIStructured.
 *
 * It prints one line per sample: what it is, what was expected, the model's
 * cold_pitch and relationship, and whether Motion's own rule on the answer
 * (pitchVerdict) would let a pitch verdict through. The checks that need no AI
 * (never written to, never touched, no one known on it) would then decide, and
 * for a first email from a stranger they agree. It fails when a sample marked
 * "track" would be filtered: that is a real prospect, partner or funder hidden.
 * Read the lines too: a pitch that gets through tracked costs only a Spam
 * click, so the suite doesn't fail on it.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const noDatabase = () => {
    throw new Error("The pitch dry run makes no database call.");
  };
  return {
    ...(await importOriginal<typeof import("@/lib/db")>()),
    query: noDatabase,
    queryOne: noDatabase,
    pool: { query: noDatabase, connect: noDatabase },
  };
});
// OpenAI's key, model and effort settings, from the environment alone.
vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  getSetting: async (key: string, fallback = "") =>
    process.env[key.toUpperCase().replace(/\./g, "_")] || fallback,
}));

import { completeOpenAIStructured } from "@/lib/openai-responses";
import {
  CLASSIFICATION_EFFORT,
  classificationSchema,
  sorterInput,
  sorterInstruction,
  validateClassification,
  type SortInput,
} from "../ai/sorter";
import { dayInNewYork } from "../dates";
import { pitchVerdict } from "../store/pitches";
import { pitchSamples, type PitchSample } from "./pitch-dry-run-samples";

const run = !!process.env.OPENAI_API_KEY && process.env.PITCH_DRY_RUN === "1";
// Settings' default stages and output allowance (crm_settings).
const STAGES = [
  "exploring",
  "meeting",
  "proposal",
  "trial",
  "customer",
  "parked",
  "not_a_fit",
];
const MAX_OUTPUT_TOKENS = 2048;

/** The sample as the sync would give it to the sorter: one email in, from a
 * stranger the CRM knows nothing about, with no deals to match. */
function inputOf(sample: PitchSample): SortInput {
  return {
    participants: [{ name: sample.name, email: sample.email }],
    messages: [
      {
        direction: "in",
        kind: "human",
        date: "2026-11-09T15:00:00.000Z",
        // As crm_messages keeps it: the address, and the body alone (the
        // sorter is never given the subject).
        sender: sample.email,
        text: sample.text,
      },
    ],
    context: [
      { name: sample.name, title: null, relationship: null, company_id: null },
    ],
    candidateDeals: [],
  };
}

describe.skipIf(!run)("cold-pitch dry run against the real model", () => {
  it.each(pitchSamples.map((s) => [s.label, s] as const))(
    "%s",
    async (_label, sample) => {
      // A late ask must really come after what the sorter keeps.
      if (sample.askStartsWith)
        expect(sample.text.indexOf(sample.askStartsWith)).toBeGreaterThan(850);
      const input = sorterInput(inputOf(sample));
      const { value } = await completeOpenAIStructured(
        [
          { role: "system", content: sorterInstruction(STAGES, dayInNewYork()) },
          { role: "user", content: JSON.stringify(input) },
        ],
        "crm_classification",
        classificationSchema,
        undefined,
        {
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          reasoningEffort: CLASSIFICATION_EFFORT,
        },
      );
      const answer = validateClassification(value, input, STAGES);
      const through = pitchVerdict(answer);
      console.log(
        [
          sample.label,
          `expected: ${sample.expect}`,
          `cold_pitch: ${answer.cold_pitch}`,
          `relationship: ${answer.relationship}`,
          `pitch verdict through: ${through ? "yes" : "no"}`,
        ].join(" | "),
      );
      if (sample.expect === "track") expect(through).toBe(false);
    },
    180_000,
  );
});
