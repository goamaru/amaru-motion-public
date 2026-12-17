/**
 * Manual draft quality review. NOT part of `npm test` — it calls a real model,
 * costs tokens, and is not deterministic.
 *
 *   MLX_API_KEY=sk-... npm run draft:check
 *
 * Env: vitest.live.config.ts auto-loads .env.local (vitest, unlike `next dev`,
 * does not). The DB is reached via DATABASE_URL — or the legacy MOTION_DB_URL —
 * from that file; streamAssistantText reads the model settings from the DB.
 * MLX_API_KEY is a Vercel "Sensitive" var, so `vercel env pull` only writes a
 * short stub; pass the real key on the command line as shown above (an exported
 * value overrides the file). It matters only when the DB `settings.mlx_api_key`
 * row is blank — otherwise getSetting uses the stored key.
 *
 * This exists because four of the five fixes in the 2026-07-23 prompt rebuild
 * were found by reading one draft at a time, and the fifth batch of defects was
 * found the same way. Read the output. The assertions below catch only the
 * mechanical regressions; the voice is the part you have to judge yourself.
 */
import { describe, expect, it } from "vitest";
import { streamAssistantText } from "@/lib/assistant-provider";
import {
  DRAFT_TEMPERATURE,
  buildSystemPrompt,
  type DraftContext,
  type DraftFacts,
} from "@/lib/draft-prompt";
import type { FullMessage } from "@/lib/google-gmail";

const FACTS: DraftFacts = {
  today: "Saturday, July 25, 2026",
  timeZone: "America/New_York",
  bookingLink: "https://calendar.app.google/example",
  availability: [],
  schedulingRequested: false,
};

const SCHEDULING_FACTS: DraftFacts = {
  ...FACTS,
  schedulingRequested: true,
  availability: [
    { dateLabel: "Monday, July 27", windows: ["9:00 AM–11:00 AM EDT"] },
    { dateLabel: "Tuesday, July 28", windows: ["1:00 PM–3:00 PM EDT"] },
  ],
};

function message(overrides: Partial<FullMessage> = {}): FullMessage {
  return {
    id: "m1",
    threadId: "t1",
    // Invented — never a real correspondent or their real employer's domain.
    // Rules, not few-shot examples, encode the voice specifically so that
    // real names and client content never reach the model provider (see
    // HANDOFF_2026-07-23_EMAIL_DRAFTING.md, decision #4); this harness must
    // hold to the same rule on every `npm run draft:check`.
    from: "Dana Whitfield <d.whitfield@example.org>", // Riverbend Economic Council
    to: "arturo@goamaru.com",
    subject: "Some interesting data regarding AI and state voters",
    snippet: "",
    date: "2026-07-21T14:00:00Z",
    isRead: true,
    body: "Some interesting data regarding AI and state voters",
    attachments: [],
    ...overrides,
  };
}

async function draft(
  instruction: string,
  context: DraftContext,
  facts: DraftFacts
): Promise<string> {
  const stream = await streamAssistantText(
    [
      { role: "system", content: buildSystemPrompt(context, facts, instruction) },
      { role: "user", content: instruction },
    ],
    { temperature: DRAFT_TEMPERATURE }
  );

  const reader = stream.getReader();
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += value;
  }
  return out.trim();
}

const GENRES: Array<{
  name: string;
  instruction: string;
  context: DraftContext;
  facts: DraftFacts;
  /** Something the draft must not say because Arturo never said it. */
  mustNotInvent?: RegExp;
}> = [
  {
    name: "one-line FYI (the draft that started this)",
    instruction:
      "Thanks for sharing. There's a lot of great information coming from them. Much of the data isn't surprising but great insight for how you need to frame your work.",
    context: { mode: "reply", replyingTo: message(), instructionMode: "polish" },
    facts: FACTS,
  },
  {
    name: "one-line FYI, briefed rather than polished",
    instruction: "Thank him for sharing and say the framing is the useful part.",
    context: { mode: "reply", replyingTo: message(), instructionMode: "brief" },
    facts: FACTS,
  },
  {
    name: "warm introduction",
    instruction: "Thank Clare for the introduction and open a conversation with Dana.",
    context: {
      mode: "reply",
      replyingTo: message({
        from: "Clare Lund <cladd@example.org>",
        cc: "Dana Reyes <dana@example.com>",
        subject: "Intro: Arturo <> Dana",
        body: "Arturo, meet Dana, who runs operations at Fieldwork. Dana, Arturo founded Amaru. I'll let you two take it from here.",
      }),
      instructionMode: "brief",
    },
    facts: FACTS,
  },
  {
    name: "decline",
    instruction: "Decline the sponsorship but offer to help promote the event.",
    context: {
      mode: "reply",
      replyingTo: message({
        subject: "Conference Sponsorship",
        body: "We'd love to have Amaru as a $5,000 sponsor of our October conference. Can we count you in?",
      }),
      instructionMode: "brief",
    },
    facts: FACTS,
  },
  {
    name: "scheduling with real windows",
    instruction: "Offer him two times next week for a call.",
    context: { mode: "reply", replyingTo: message(), instructionMode: "brief" },
    facts: SCHEDULING_FACTS,
  },
  {
    name: "forwarding note",
    instruction: "Forward this to the team and explain why it matters.",
    context: { mode: "forward", replyingTo: message(), instructionMode: "brief" },
    facts: FACTS,
  },
  {
    // A real draft answered an invitation "I'm coming solo and will bring a
    // side to share" when Arturo had said nothing about either.
    name: "invitation, notes that answer only attendance",
    instruction: "yes, see you there",
    context: {
      mode: "reply",
      replyingTo: message({
        from: "Maren Osgood <maren@example.org>",
        subject: "Dinner on September 26",
        body: "We'd love to have you for dinner on September 26 with Lena, Priya, and Tomas. Will you be bringing anyone? And could you bring a side or a dessert?",
      }),
      instructionMode: "notes",
    },
    facts: FACTS,
    mustNotInvent:
      /\bsolo\b|\bon my own\b|\bplus[- ]one\b|\b(?:I'll|I will|happy to|glad to) bring\b|\bbring(?:ing)? (?:a|an|some) (?:side|dish|dessert|salad|wine)\b/i,
  },
];

describe("draft quality review", () => {
  it.each(["notes", "polish", "boss_test"] as const)(
    "preserves a caring follow-up after illness in %s mode without adding a booking link",
    async (instructionMode) => {
      const earlier = message({ id: "illness", body: "Estoy enfermita hoy. Can we reschedule?" });
      const last = message({ id: "support", from: "Arturo Natella <arturo@example.org>",
        to: earlier.from, body: "I hope you feel better soon. I'll check in next week." });
      const body = await draft("Hola - how are you feeling? Are you free to meet next week?", {
        mode: "reply", instructionMode, schedulingMode: "manual",
        replyingTo: earlier, thread: [earlier, last],
      }, FACTS);

      console.log(`\nCaring follow-up (${instructionMode}):\n${body}\n`);
      expect(body).toMatch(/^Hola\b/i);
      expect(body).toMatch(/how (?:are you|have you been) feeling|(?:are you|feeling) (?:any )?better/i);
      expect(body).toMatch(/next week/i);
      expect(body).not.toMatch(/https?:\/\/|booking link|calendar link|I've (?:held|reserved)/i);
    },
  );

  for (const genre of GENRES) {
    it(`drafts: ${genre.name}`, async () => {
      const body = await draft(genre.instruction, genre.context, genre.facts);

      console.log(`\n${"=".repeat(72)}\n${genre.name}\n${"=".repeat(72)}\n${body}\n`);

      // The headline fix of this branch, checked against real model output:
      // every draft opens with a greeting. Nothing else in this harness
      // verified that "Hi Dana," (or a nameless "Hi," / "Dana,") actually
      // showed up, rather than the assessment-not-an-email failure mode.
      expect(body).toMatch(
        /^\s*(hi|hello|hey|dear|good (morning|afternoon|evening))\b|^\s*[A-Z][\p{L}'’-]+,/iu
      );

      // The mechanical regressions. Voice is for your eyes, not these asserts.
      if (genre.facts.schedulingRequested === false) {
        expect(body).not.toMatch(/follow up (shortly )?with (some )?times/i);
      }
      expect(body).not.toMatch(/\[.*(link|url|placeholder).*\]/i);
      expect(body).not.toMatch(/^(Subject|Re):/im);
      if (genre.mustNotInvent) {
        expect(body).not.toMatch(genre.mustNotInvent);
      }

      // Genre 1 reproduces the exact draft that started this work, in Polish
      // mode: it inverted "your work" to "our work" and dropped "Thanks for
      // sharing" from the user's own instruction. Check both directly.
      if (genre.context.instructionMode === "polish") {
        expect(body).not.toMatch(/\bour work\b/i);
        expect(body).toMatch(/thank|thanks/i);
      }
    });
  }
});
