import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FullMessage } from "@/lib/google-gmail";

const { getOpenSlotsForDay, getSchedulingTimeZone, getSetting } = vi.hoisted(
  () => ({
    getOpenSlotsForDay: vi.fn(),
    getSchedulingTimeZone: vi.fn(),
    getSetting: vi.fn(),
  })
);

vi.mock("@/lib/calendar-busy", () => ({
  getOpenSlotsForDay,
  getSchedulingTimeZone,
}));
vi.mock("@/lib/settings", () => ({ getSetting }));

import { ARTURO_VOICE_RULES } from "@/lib/draft-writer/voice";
import {
  EMAIL_WRITING_VOICE_PROMPT,
  buildSystemPrompt,
  buildDraftTonePolicy,
  normalizeDraftTone,
  deriveRecipientFirstName,
  gatherDraftFacts,
  holdSlotLine,
  looksLikeSchedulingRequest,
  normalizeInstructionMode,
  type DraftContext,
  type DraftFacts,
} from "@/lib/draft-prompt";

beforeEach(() => {
  getSchedulingTimeZone.mockReset().mockResolvedValue("America/New_York");
  getSetting.mockReset().mockResolvedValue("");
  getOpenSlotsForDay.mockReset();
});

function makeMessage(overrides: Partial<FullMessage> = {}): FullMessage {
  return {
    id: "m1",
    threadId: "t1",
    from: "Clare Lund <cladd@example.org>",
    to: "arturo@goamaru.com",
    subject: "Conference Sponsorship",
    snippet: "",
    date: "2026-07-19T01:46:03Z",
    isRead: true,
    body: "Hello",
    attachments: [],
    ...overrides,
  };
}

const NO_FACTS: DraftFacts = {
  today: "Thursday, July 23, 2026",
  timeZone: "America/New_York",
  bookingLink: "",
  availability: [],
  schedulingRequested: false,
};

describe("draft system prompt — context budget", () => {
  it("keeps a realistic email body intact that the old 500-char cap would have cut", () => {
    const body = `${"A".repeat(2_000)}SIGNAL_AT_END`;

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ body }),
    });

    expect(prompt).toContain("SIGNAL_AT_END");
    expect(prompt).not.toContain("[... truncated ...]");
  });

  it("still bounds a pathologically long body", () => {
    const body = `${"A".repeat(12_500)}SHOULD_BE_CUT`;

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ body }),
    });

    expect(prompt).not.toContain("SHOULD_BE_CUT");
    expect(prompt).toContain("[... truncated ...]");
  });

  it("includes the WHOLE prior thread for a real conversation", () => {
    // "Not getting the full context" was the complaint that raised the caps:
    // a five-message negotiation must arrive intact, first message included.
    const prior = [1, 2, 3, 4, 5].map((n) =>
      makeMessage({ id: `m${n}`, body: `BODY_${n}` })
    );
    const replyingTo = makeMessage({ id: "target", body: "current message" });

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo,
      thread: [...prior, replyingTo],
    });

    for (const n of [1, 2, 3, 4, 5]) {
      expect(prompt).toContain(`BODY_${n}`);
    }
  });

  it("sheds the OLD end first when the thread outgrows the total budget", () => {
    // 20 messages × 4,000 chars = 80K against a 60K budget: the newest
    // messages must all survive and the oldest must be the ones that fall.
    const prior = Array.from({ length: 20 }, (_, i) =>
      makeMessage({ id: `m${i + 1}`, body: `BODY_${i + 1}_${"x".repeat(4_000)}` })
    );
    const replyingTo = makeMessage({ id: "target", body: "current message" });

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo,
      thread: [...prior, replyingTo],
    });

    expect(prompt).toContain("BODY_20_");
    expect(prompt).toContain("BODY_10_");
    expect(prompt).not.toContain("BODY_1_");
  });
});

describe("draft system prompt — HTML email bodies", () => {
  it("keeps the sender's message when an HTML email's markup alone exceeds the body budget", () => {
    // Gmail returns text/html first. Outlook styles can run past 12K chars on
    // their own, which used to truncate the actual message out of the prompt.
    const body = `<html><head><style>${"p.MsoNormal{margin:0in;font-size:11.0pt;} ".repeat(400)}</style></head><body><p class="MsoNormal">Please revise the budget to $38k by Friday.</p></body></html>`;

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ body }),
    });

    expect(prompt).toContain("Please revise the budget to $38k by Friday.");
    expect(prompt).not.toContain("MsoNormal");
    expect(prompt).not.toContain("[... truncated ...]");
  });

  it("presents the new message first and quoted history as labeled context", () => {
    const body = `<div dir="ltr">Sounds good. Let&#39;s lock the Worcester venue for October 21.</div><div class="gmail_quote"><div class="gmail_attr">On Mon, Sep 14, 2026 at 9:02 AM Arturo Natella &lt;arturo@goamaru.com&gt; wrote:<br></div><blockquote class="gmail_quote"><div dir="ltr">Would a quick call this week help us finalize?</div></blockquote></div>`;

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ body }),
    });

    const replyingTo = prompt.indexOf("## Email being replied to:");
    const newMessage = prompt.indexOf(
      "Sounds good. Let's lock the Worcester venue for October 21."
    );
    const quotedHeading = prompt.indexOf("## Quoted history inside that email");
    const quotedText = prompt.indexOf(
      "Would a quick call this week help us finalize?"
    );

    expect(replyingTo).toBeGreaterThan(-1);
    expect(newMessage).toBeGreaterThan(replyingTo);
    expect(quotedHeading).toBeGreaterThan(newMessage);
    expect(quotedText).toBeGreaterThan(quotedHeading);
    expect(prompt).toMatch(/do not answer it as if it were new/i);
  });

  it("bounds quoted history on its own budget", () => {
    const body = `<div dir="ltr">New note.</div><div class="gmail_quote"><blockquote class="gmail_quote">${"Q".repeat(6_000)}QUOTE_END</blockquote></div>`;

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ body }),
    });

    expect(prompt).toContain("New note.");
    expect(prompt).not.toContain("QUOTE_END");
    expect(prompt).toContain("[... truncated ...]");
  });

  it("reads a forwarded email as one message instead of splitting off history", () => {
    // Outlook forwards carry the same From/Sent/Subject header as replies; only
    // the subject says the content below it is the point of the email.
    const body =
      "FYI, see below.\n\n________________________________\nFrom: Vendor Co <sales@vendor.example>\nSent: Monday, September 14, 2026 9:02 AM\nSubject: Pricing\n\nOur pricing for 2027 is attached.";

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ subject: "FW: Pricing", body }),
    });

    expect(prompt).not.toContain("## Quoted history inside that email");
    expect(prompt).toContain("Our pricing for 2027 is attached.");
  });

  // Leaving an email saves the reply card as a Gmail draft in that thread. An
  // invented AI reply would otherwise come back as "what Arturo wrote earlier".
  it("leaves unsent drafts out of the thread", () => {
    const earlier = makeMessage({ id: "m0", body: "You're invited on September 26." });
    const draft = makeMessage({
      id: "d1",
      from: "Arturo Natella <arturo@goamaru.com>",
      labels: ["DRAFT"],
      body: "I'm coming solo and will bring a side to share.",
    });
    const replyingTo = makeMessage({ id: "target", body: "current message" });

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo,
      thread: [earlier, draft, replyingTo],
    });

    expect(prompt).toContain("You're invited on September 26.");
    expect(prompt).not.toContain("coming solo");
  });

  it("reads earlier thread messages as text rather than markup", () => {
    const earlier = makeMessage({
      id: "earlier",
      body: '<div dir="ltr">Budget&nbsp;approved &mdash; thanks!</div>',
    });
    const replyingTo = makeMessage({ id: "target", body: "current message" });

    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo,
      thread: [earlier, replyingTo],
    });

    expect(prompt).toContain("Budget approved — thanks!");
    expect(prompt).not.toContain('<div dir="ltr">');
  });
});

describe("draft system prompt — executive voice", () => {
  it("positions the writer as a peer rather than a supplicant", () => {
    expect(buildSystemPrompt()).toMatch(/confidence and respect between peers/i);
  });

  it("bans permission-seeking constructions", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toMatch(/Never ask permission to do your job/i);
    expect(prompt).toMatch(/"just", "maybe", "hopefully", and "sorry"/i);
  });

  it("offers verified options when asked but preserves an availability check-in", () => {
    expect(buildSystemPrompt()).toMatch(/verified options are supplied, offer those options/i);
    expect(buildSystemPrompt()).toMatch(/Otherwise preserve his availability question/i);
  });

  it("bans over-explaining, not only over-explained declines", () => {
    expect(buildSystemPrompt()).toMatch(/Do not over-explain or justify/i);
  });

  // A real draft replying to a warm introduction opened straight with the
  // agenda and never acknowledged the person who made the introduction. The
  // credit-their-thinking rule only governed the WORDING of thanks, never
  // obliged them — and "lead with the agenda, never throat-clearing" read as a
  // reason to skip it. Both halves are asserted here.
  it("requires the introducer to be acknowledged first", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toMatch(/## Introductions/);
    expect(prompt).toMatch(/the introducer comes first/i);
    expect(prompt).toMatch(/thank them for the thoughtful introduction/i);
  });

  it("explicitly stops 'lead with the agenda' from suppressing that", () => {
    expect(buildSystemPrompt()).toMatch(
      /"Lead with the agenda" does not override this/i
    );
  });

  // The rules are US-English business email; British spellings in the
  // instructions risk bleeding into the drafts they produce.
  it("uses US spelling throughout", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).not.toMatch(/apologis|empathis|organis|recognis/i);
  });

  it("keeps the structural habits worth keeping", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toMatch(/Engage with specifics/);
    expect(prompt).toMatch(/Match the length of the incoming email/);
    expect(prompt).toMatch(/decline plainly and pivot/);
  });

  it("no longer forces every email into 2-4 sentences", () => {
    expect(buildSystemPrompt()).not.toMatch(/2-4 sentences/);
  });

  // "Most emails need at least two paragraphs" fought "match the length of the
  // incoming email" and won. A one-sentence FYI got a two-paragraph reply whose
  // second paragraph was invented. Length is decided by the incoming email only.
  it("no longer forces a paragraph minimum", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).not.toMatch(/at least two paragraphs/i);
    expect(prompt).toMatch(/Match the length of the incoming email/);
    expect(prompt).toMatch(/Separate paragraphs with a BLANK LINE/i);
  });

  it("forbids inventing dates, times, and URLs", () => {
    expect(buildSystemPrompt()).toMatch(/Never invent a date, time, or URL/i);
  });

  it("still forbids a sign-off, which the app appends itself", () => {
    expect(buildSystemPrompt()).toMatch(/no sign-off/i);
  });

  // A real draft returned an assessment instead of an email: "no further reply
  // is required at this time". The prompt said "write the email body" but never
  // ruled out writing ABOUT the email, and the un-truncated thread gave the
  // model plenty to analyse instead.
  it("makes the output contract explicit: the body, nothing else", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toMatch(/Your entire output is the email body/i);
    expect(prompt).toMatch(/Never write ABOUT the email/i);
  });

  it("forbids declining to write when a reply seems unnecessary", () => {
    expect(buildSystemPrompt()).toMatch(
      /write the shortest courteous reply instead/i
    );
  });

  // plainTextToHtml splits on blank lines; without them the whole draft renders
  // as a single bunched-up paragraph.
  it("tells the model to separate paragraphs with a blank line", () => {
    expect(buildSystemPrompt()).toMatch(/Separate paragraphs with a BLANK LINE/i);
  });

  it("omits thread context entirely for a brand-new email", () => {
    const prompt = buildSystemPrompt({
      mode: "new",
      replyingTo: makeMessage({ body: "PRIOR_CONTENT" }),
    });

    expect(prompt).not.toContain("PRIOR_CONTENT");
  });
});

// The prompt was ~12 prohibitions and ~2 obligations. Prohibitions can only
// subtract, so nothing ever required a greeting — and "lead with the agenda,
// never throat-clearing" read as a reason to skip one. This is the same bug as
// the unthanked introducer (handoff fix #4), one courtesy element over.
describe("draft system prompt — obligations", () => {
  it("has a section for what every email must contain", () => {
    expect(buildSystemPrompt()).toMatch(/## Every email includes/);
  });

  it("requires a greeting", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toMatch(/A greeting\./);
    expect(prompt).toMatch(/Mirror their register/i);
  });

  it("requires a specific acknowledgment of what they wrote", () => {
    expect(buildSystemPrompt()).toMatch(/Engage with specifics/);
  });

  // A real draft replied to an invitation with "I'm coming solo and will bring
  // a side to share" — answers only Arturo could give, and he gave none. The
  // obligation to engage with specifics had no limit on answering for him.
  it("never answers for Arturo what nobody supplied", () => {
    const prompt = buildSystemPrompt({ mode: "reply", replyingTo: makeMessage() });

    expect(prompt).toMatch(/Engaging with a question is not answering it for Arturo/i);
    expect(prompt).toMatch(/Never state a fact or decision about Arturo that nobody supplied/i);
    expect(prompt).toMatch(/whether he will attend, who he is bringing, what he will contribute/i);
    expect(prompt).toMatch(/leave that question out of the reply/i);
  });

  it.each(["brief", "notes", "polish", "boss_test"] as const)(
    "keeps that rule in %s mode",
    (instructionMode) => {
      expect(
        buildSystemPrompt({ mode: "reply", replyingTo: makeMessage(), instructionMode })
      ).toMatch(/Never state a fact or decision about Arturo that nobody supplied/i);
    }
  );

  // FACTS also carries CRM history — other people's words, marked untrusted —
  // and a booking link. Neither may answer for Arturo.
  it("lets only his instruction, his sent messages, and held or open times answer for him", () => {
    const prompt = buildSystemPrompt({ mode: "reply", replyingTo: makeMessage() });

    expect(prompt).toMatch(
      /Only his instruction, messages he sent earlier in this thread, and the calendar holds or open times listed in FACTS can supply those/i
    );
    expect(prompt).toMatch(/Contact history is background, never a source for his answers/i);
  });

  it("ranks not answering for Arturo above every other rule", () => {
    const prompt = buildSystemPrompt({ mode: "reply", replyingTo: makeMessage() });

    expect(prompt).toMatch(/This outranks every other rule in this prompt/i);
    expect(prompt).toMatch(
      /Be responsive to the specific points raised in the email below, without answering for Arturo/i
    );
    expect(prompt).toMatch(
      /pivot to something he can offer when his instruction or the thread supplies it/i
    );
    expect(prompt).toMatch(
      /one specific detail about your connection to them when his instruction or the thread supplies it/i
    );
  });

  it("permits no next step rather than a manufactured one", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toMatch(/A real next step, or none at all/i);
    expect(prompt).toMatch(/Never manufacture a meeting/i);
  });

  it("stops 'lead with the agenda' from suppressing any courtesy element", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toMatch(/These are obligations\./);
    expect(prompt).toMatch(/it never suppresses a greeting or an acknowledgment/i);
  });

  it("keeps the prohibitions in their own section", () => {
    expect(buildSystemPrompt()).toMatch(/## Never/);
  });

  // Task 1 of fix #4 lives on: the introducer exception must survive the split.
  it("keeps the Introductions exception verbatim", () => {
    expect(buildSystemPrompt()).toMatch(
      /"Lead with the agenda" does not override this/i
    );
  });
});

describe("draft system prompt — FACTS block", () => {
  it("states the booking link when one is configured", () => {
    const prompt = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      bookingLink: "https://calendar.app.google/abc123",
    });

    expect(prompt).toContain("https://calendar.app.google/abc123");
  });

  it("tells the model NOT to emit a placeholder when no link is configured", () => {
    const prompt = buildSystemPrompt(undefined, NO_FACTS);

    expect(prompt).toMatch(/NOT CONFIGURED/);
    expect(prompt).toMatch(/do not include a booking link or a placeholder/i);
  });

  it("lists real open windows and restricts the model to them", () => {
    const prompt = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      availability: [
        {
          dateLabel: "Friday, July 24",
          windows: ["9:00 AM–11:00 AM EDT", "2:00 PM–4:00 PM EDT"],
        },
      ],
    });

    expect(prompt).toMatch(/offer only from this list/i);
    expect(prompt).toContain("Friday, July 24: 9:00 AM–11:00 AM EDT, 2:00 PM–4:00 PM EDT");
  });

  it("pins a scheduling reply to the exact options that will be held", () => {
    const prompt = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      bookingLink: "https://cal.example.com/strategy",
      schedulingRequested: true,
      calendarHolds: {
        meetingTypeName: "Strategy meeting",
        durationMinutes: 60,
        meetingMode: "zoom",
        slots: [
          {
            start: "2026-07-28T14:00:00.000Z",
            end: "2026-07-28T15:00:00.000Z",
          },
          {
            start: "2026-07-29T18:30:00.000Z",
            end: "2026-07-29T19:30:00.000Z",
          },
          {
            start: "2026-07-31T15:00:00.000Z",
            end: "2026-07-31T16:00:00.000Z",
          },
        ],
      },
    });

    expect(prompt).toMatch(/Calendar holds: CREATE all 3 exact options/i);
    expect(prompt).toContain("Strategy meeting; duration: 60 minutes; format: Zoom");
    expect(prompt).toContain("Tuesday, July 28 from 10:00 AM EDT to 11:00 AM EDT");
    expect(prompt).toMatch(/Do not add, remove, round, or substitute/i);
    // Byte for byte: the comparison page finds held times written as these lines.
    expect(prompt).toContain(
      "include every option:\n" +
        "- Tuesday, July 28 from 10:00 AM EDT to 11:00 AM EDT\n" +
        "- Wednesday, July 29 from 2:30 PM EDT to 3:30 PM EDT\n" +
        "- Friday, July 31 from 11:00 AM EDT to 12:00 PM EDT\n" +
        "Do not add, remove, round, or substitute any date or time."
    );
  });

  it("writes a held option's line with holdSlotLine, as the FACTS block lists it", () => {
    expect(holdSlotLine({ start: "2026-07-29T18:30:00.000Z", end: "2026-07-29T19:30:00.000Z" }, "America/New_York")).toBe(
      "Wednesday, July 29 from 2:30 PM EDT to 3:30 PM EDT"
    );
    expect(holdSlotLine({ start: "2026-12-16T15:00:00.000Z", end: "2026-12-16T15:30:00.000Z" }, "America/New_York")).toBe(
      "Wednesday, December 16 from 10:00 AM EST to 10:30 AM EST"
    );
  });

  it("includes contact history as silent relationship context", () => {
    const prompt = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      contactHistory: {
        name: "Maya Rodriguez",
        jobTitle: "Partnerships Director",
        company: "Northstar",
        lifecycleStage: "opportunity",
        lastContactedAt: "2026-09-01T14:00:00.000Z",
        deals: [{ name: "Employer partnership", stage: "evaluation" }],
        recentActivity: [
          {
            type: "email",
            subject: "Pilot scope",
            body: "Maya shared the revised pilot scope.",
            timestamp: "2026-09-01T14:00:00.000Z",
          },
        ],
      },
    });

    expect(prompt).toContain("Maya Rodriguez · Partnerships Director · Northstar");
    expect(prompt).toContain("Deal: Employer partnership (evaluation)");
    expect(prompt).toContain("Maya shared the revised pilot scope");
    expect(prompt).toMatch(/never mention HubSpot, CRM/i);
  });

  it("says the lookup failed rather than presenting an empty calendar as wide open", () => {
    const prompt = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      availabilityError: "Google Calendar 401",
    });

    expect(prompt).toMatch(/UNAVAILABLE/);
    expect(prompt).toMatch(/Do not state any specific time/i);
  });

  // A real draft replying to a one-line FYI about polling data ended with "I'll
  // follow up shortly with some times for us to connect." Nobody asked for a
  // meeting. gatherDraftFacts returns availability: [] for any non-scheduling
  // instruction, and buildFactsBlock's fallback said "say you will follow up
  // with times" — so the prompt itself requested the phantom meeting.
  it("says nothing at all about availability when scheduling was never requested", () => {
    const prompt = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      schedulingRequested: false,
    });

    expect(prompt).not.toMatch(/follow up with times/i);
    expect(prompt).not.toMatch(/Availability:/);
  });

  it("promises to follow up when scheduling was requested but nothing is free", () => {
    const prompt = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      schedulingRequested: true,
    });

    expect(prompt).toMatch(/none supplied/i);
    expect(prompt).toMatch(/say you will follow up with times/i);
  });

  it("keeps the four availability states distinct", () => {
    const notAsked = buildSystemPrompt(undefined, { ...NO_FACTS, schedulingRequested: false });
    const failed = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      schedulingRequested: true,
      availabilityError: "Google Calendar 401",
    });
    const none = buildSystemPrompt(undefined, { ...NO_FACTS, schedulingRequested: true });
    const some = buildSystemPrompt(undefined, {
      ...NO_FACTS,
      schedulingRequested: true,
      availability: [{ dateLabel: "Friday, July 24", windows: ["9:00 AM–11:00 AM EDT"] }],
    });

    expect(notAsked).not.toMatch(/Availability:|Open times/);
    expect(failed).toMatch(/UNAVAILABLE/);
    expect(none).toMatch(/none supplied/i);
    expect(some).toMatch(/offer only from this list/i);
    expect(new Set([failed, none, some]).size).toBe(3);
  });
});

describe("looksLikeSchedulingRequest", () => {
  it.each([
    "offer him two times next week",
    "propose a call",
    "send my calendar link",
    "when are you free?",
    "let's schedule something",
    "reschedule this meeting",
  ])("treats %j as a scheduling request", (instruction) => {
    expect(looksLikeSchedulingRequest(instruction)).toBe(true);
  });

  it.each(["decline politely", "thank her for the introduction"])(
    "treats %j as ordinary drafting",
    (instruction) => {
      expect(looksLikeSchedulingRequest(instruction)).toBe(false);
    }
  );
});

describe("deriveRecipientFirstName", () => {
  it.each([
    ["Aaron Varga <a.varga@valleyedc.com>", "Aaron"],
    ["Clare Lund <cladd@example.org>", "Clare"],
    // Outlook/Exchange "Last, First" — was "Varga" (the surname). Finding 2.
    ['"Varga, Aaron" <a.varga@valleyedc.com>', "Aaron"],
    ["Aaron <aaron@example.com>", "Aaron"],
  ])("takes the first name out of %j", (from, expected) => {
    expect(deriveRecipientFirstName(from)).toBe(expected);
  });

  it.each([
    "a.varga@valleyedc.com",
    "<a.varga@valleyedc.com>",
    "",
    "   ",
  ])("returns null when %j carries no display name", (from) => {
    expect(deriveRecipientFirstName(from)).toBeNull();
  });

  it.each(["N/A <bot@x.com>", "Support2 <support@x.com>", "---A <x@y.com>", "42 <x@y.com>"])(
    "refuses %j as a first name rather than greeting someone by it",
    (from) => {
      expect(deriveRecipientFirstName(from)).toBeNull();
    }
  );

  it.each([
    ["José García <jose@example.com>", "José"],
    // "Last, First" again, this time with a non-ASCII name. Finding 2.
    ["Müller, Anna <anna@example.de>", "Anna"],
    ["Jean-Luc Picard <jl@example.com>", "Jean-Luc"],
    ["O'Brien <ob@example.com>", "O'Brien"],
  ])("keeps %j, which an ASCII-only rule would have dropped", (from, expected) => {
    expect(deriveRecipientFirstName(from)).toBe(expected);
  });

  it.each(["Jean- <jl@example.com>", "D- <d@example.com>", "St- <s@example.com>"])(
    "refuses %j rather than greeting someone as \"Hi Jean-,\"",
    (from) => {
      expect(deriveRecipientFirstName(from)).toBeNull();
    }
  );

  it("still accepts a single-letter given name", () => {
    expect(deriveRecipientFirstName("A Nguyen <a@example.com>")).toBe("A");
  });

  // Finding 2: take the first name whenever we can tell which token it is.
  it.each([
    ["Aaron Varga <a.varga@valleyedc.com>", "Aaron"],
    ["Varga, Aaron <a.varga@valleyedc.com>", "Aaron"],
    ["Aaron Varga, PhD <a@example.com>", "Aaron"],
    ["Dr Aaron Varga <a@example.com>", "Aaron"],
    ["Ms. Anna Müller <anna@example.de>", "Anna"],
    ["Mary Jane Smith <mjs@example.com>", "Mary"],
  ])("takes the first name out of %j", (from, expected) => {
    expect(deriveRecipientFirstName(from)).toBe(expected);
  });

  // Finding 2: emit no name when there is genuinely no person to name — the
  // model still sees the raw From: line and can decide for itself.
  it.each([
    "Valley EDC <info@valleyedc.com>",
    "Acme Holdings LLC <hello@acme.com>",
    "Pinewood Economic Development Council <info@pedc.org>",
    "Support <support@example.com>",
    "no-reply <no-reply@example.com>",
  ])("emits no name for %j, which is not a person", (from) => {
    expect(deriveRecipientFirstName(from)).toBeNull();
  });
});

describe("draft system prompt — recipient", () => {
  it("names the recipient when replying", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ from: "Aaron Varga <a.varga@valleyedc.com>" }),
    });

    expect(prompt).toMatch(/Recipient's first name: Aaron\b/);
    expect(prompt).toMatch(/greeting that names them/i);
  });

  // On a forward, replyingTo.from is the person being forwarded, not the person
  // being written to. Naming them would greet entirely the wrong human.
  it("refuses to name anyone when forwarding", () => {
    const prompt = buildSystemPrompt({
      mode: "forward",
      replyingTo: makeMessage({ from: "Aaron Varga <a.varga@valleyedc.com>" }),
    });

    expect(prompt).not.toMatch(/Recipient's first name: Aaron/);
    expect(prompt).toMatch(/UNKNOWN/);
    expect(prompt).toMatch(/does not name anyone/i);
  });

  it("refuses to name anyone for a brand-new email", () => {
    const prompt = buildSystemPrompt({ mode: "new" });

    expect(prompt).toMatch(/Recipient's first name: UNKNOWN/);
  });

  it("falls back to a nameless greeting when the sender has no display name", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ from: "a.varga@valleyedc.com" }),
    });

    expect(prompt).toMatch(/Recipient's first name: UNKNOWN/);
  });

  // Answering his own unanswered follow-up, the reply goes to the people it
  // went to. Greeting its sender told the model to write "Hi Arturo,".
  const ownFollowUp = makeMessage({
    from: "Arturo Natella <arturo@goamaru.com>",
    to: "Ana Lopez <ana@example.org>",
  });

  it("greets the people the reply goes to when answering his own follow-up", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: ownFollowUp,
      recipientHeader: "Ana Lopez <ana@example.org>",
    });

    expect(prompt).toMatch(/Recipient's first name: Ana\b/);
    expect(prompt).not.toMatch(/Recipient's first name: Arturo/);
  });

  it("greets the first of several people the reply goes to", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: ownFollowUp,
      recipientHeader: "Ana Lopez <ana@example.org>, Ben Ortiz <ben@example.org>",
    });

    expect(prompt).toMatch(/Recipient's first name: Ana\b/);
  });

  // Recipients arrive joined with ", " — the card sends a sender's From line
  // whole — so an unquoted "Last, First" name has a comma of its own. Split
  // there, the greeting read "Varga".
  it("keeps a recipient's unquoted \"Last, First\" name whole", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage(),
      recipientHeader: "Varga, Aaron <a.varga@valleyedc.com>, Ben Ortiz <ben@example.org>",
    });

    expect(prompt).toMatch(/Recipient's first name: Aaron\b/);
  });

  it("still greets the sender when no recipients are sent", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ from: "Aaron Varga <a.varga@valleyedc.com>" }),
      recipientHeader: "  ",
    });

    expect(prompt).toMatch(/Recipient's first name: Aaron\b/);
  });

  // Finding 3: mode "new" always hits the UNKNOWN branch, yet a "new" email's
  // instruction can itself name the recipient ("Write a follow-up to Sarah
  // confirming Thursday at 2 PM..."). The old fallback forbade using a name
  // the user supplied. A name in the user's own instruction is not a guess.
  it("lets the model use a name the instruction itself supplies, while still forbidding a guess from the address", () => {
    const prompt = buildSystemPrompt({ mode: "new" });

    expect(prompt).toMatch(
      /if the instruction names the recipient, greet them by that name/i
    );
    expect(prompt).toMatch(/Never guess a name from the email address/i);
    // Both substrings the pre-existing tests pin must survive this change.
    expect(prompt).toMatch(/UNKNOWN/);
    expect(prompt).toMatch(/does not name anyone/i);
  });
});

describe("draft system prompt — other recipients", () => {
  it("states everyone on the thread", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({
        to: "arturo@goamaru.com",
        cc: "Paul G. Silva <psilva@example.org>",
      }),
    });

    expect(prompt).toContain("To: arturo@goamaru.com");
    expect(prompt).toContain("Cc: Paul G. Silva <psilva@example.org>");
  });

  it("omits the Cc line entirely when there is no Cc", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ to: "arturo@goamaru.com", cc: undefined }),
    });

    expect(prompt).toContain("To: arturo@goamaru.com");
    expect(prompt).not.toMatch(/^Cc:/m);
    // Proves the block didn't just vanish wholesale — headers are genuinely
    // line-anchored, not merely absent because nothing rendered at all.
    expect(prompt).toMatch(/^From: /m);
  });

  it("omits the To line when it is blank", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage({ to: "" }),
    });

    expect(prompt).not.toMatch(/^To:/m);
    expect(prompt).toMatch(/^From: /m);
  });
});

describe("gatherDraftFacts", () => {
  it("skips the calendar entirely for a non-scheduling instruction", async () => {
    const facts = await gatherDraftFacts({ instruction: "decline politely" });

    expect(getOpenSlotsForDay).not.toHaveBeenCalled();
    expect(facts.availability).toEqual([]);
  });

  it("resolves real windows for a scheduling instruction", async () => {
    getOpenSlotsForDay.mockResolvedValue({
      dateLabel: "Friday, July 24",
      timeZone: "America/New_York",
      timeZoneAbbr: "EDT",
      meetingCount: 1,
      slots: [
        {
          start: "9:00 AM",
          end: "11:00 AM",
          startIso: "",
          endIso: "",
          durationMinutes: 120,
        },
      ],
    });

    const facts = await gatherDraftFacts({
      instruction: "offer him two times",
      now: new Date("2026-07-23T16:00:00Z"),
    });

    expect(getOpenSlotsForDay).toHaveBeenCalled();
    expect(facts.availability[0].windows).toEqual(["9:00 AM–11:00 AM EDT"]);
  });

  it("records why availability is missing instead of swallowing the failure", async () => {
    getOpenSlotsForDay.mockRejectedValue(new Error("Google Calendar 401"));

    const facts = await gatherDraftFacts({
      instruction: "offer him two times",
      now: new Date("2026-07-23T16:00:00Z"),
    });

    expect(facts.availability).toEqual([]);
    expect(facts.availabilityError).toBe("Google Calendar 401");
  });

  it("records that scheduling was not requested", async () => {
    const facts = await gatherDraftFacts({ instruction: "thank her for the introduction" });

    expect(facts.schedulingRequested).toBe(false);
  });

  it("records that scheduling was requested", async () => {
    getOpenSlotsForDay.mockResolvedValue({
      dateLabel: "Friday, July 24",
      timeZone: "America/New_York",
      timeZoneAbbr: "EDT",
      meetingCount: 0,
      slots: [],
    });

    const facts = await gatherDraftFacts({
      instruction: "offer him two times",
      now: new Date("2026-07-23T16:00:00Z"),
    });

    expect(facts.schedulingRequested).toBe(true);
  });
});

describe("draft system prompt — instruction mode", () => {
  it("treats the instruction as a brief by default", () => {
    const prompt = buildSystemPrompt({ mode: "reply", replyingTo: makeMessage() });

    expect(prompt).toMatch(/describes what the email should accomplish/i);
    expect(prompt).not.toMatch(/is their draft/i);
  });

  it("locks the user's meaning in polish mode", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage(),
      instructionMode: "polish",
    });

    expect(prompt).toMatch(/IS his draft/i);
    expect(prompt).toMatch(/Preserve his meaning/i);
    expect(prompt).toMatch(/whose work is whose/i);
    expect(prompt).toMatch(/Never add a commitment he did not make/i);
  });

  // Polish locks meaning but still owes the greeting obligation — otherwise it
  // would reproduce a greeting-less draft faithfully. Finding 1 (CRITICAL):
  // this test used to pin "add what the obligations require" verbatim, which
  // pulled in the WHOLE of "## Every email includes" — including "Engage with
  // specifics" and "Match the length of the incoming email" — and so obliged
  // the model to invent substance in a mode whose entire point is to preserve
  // the user's own words. That phrase is the defect this fix removes; the
  // carry-over is narrowed to just the greeting.
  it("still requires the greeting obligation in polish mode", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage(),
      instructionMode: "polish",
    });

    expect(prompt).toMatch(/## Every email includes/);
    expect(prompt).toMatch(/Add a greeting if he did not write one/i);
  });

  it("applies polish mode to a brand-new email too", () => {
    const prompt = buildSystemPrompt({ mode: "new", instructionMode: "polish" });

    expect(prompt).toMatch(/IS his draft/i);
  });

  // Finding 1: "add what the obligations require" pulled in the WHOLE of
  // "## Every email includes" — including "Engage with specifics" and "Match
  // the length of the incoming email" — which obliges the model to invent
  // substance and stretch prose in a mode whose entire point is to preserve
  // the user's own words exactly. The carry-over was only ever meant to cover
  // the greeting.
  it("does not let the obligations re-license invention in polish mode", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage(),
      instructionMode: "polish",
    });

    expect(prompt).toMatch(/Add a greeting if he did not write one/i);
    expect(prompt).toMatch(/Do not add specifics, context, or length that he did not write/i);
    expect(prompt).not.toMatch(/add what the obligations require/i);
  });

  // The reply card's AI button uses whatever Arturo typed: terse notes
  // ("decline, offer Q1") must be carried out, and draft sentences kept.
  it("carries out what Arturo typed in the reply box in notes mode", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage(),
      instructionMode: "notes",
    });

    expect(prompt).toMatch(/typed in the reply box/i);
    expect(prompt).toMatch(/Expand notes and instructions into complete sentences/i);
    expect(prompt).toMatch(/Keep every point, position, commitment, question, greeting, and acknowledgment he wrote/i);
    expect(prompt).toMatch(/whose work is whose/i);
    expect(prompt).toMatch(/Never add a meeting, follow-up, deadline, or promise he did not ask for/i);
    expect(prompt).not.toMatch(/describes what the email should accomplish/i);
    expect(prompt).not.toMatch(/IS his draft — not a description of one/i);
  });

  it("lets Arturo's notes set the length and keep a time he wrote himself", () => {
    const prompt = buildSystemPrompt({
      mode: "reply",
      replyingTo: makeMessage(),
      instructionMode: "notes",
    });

    expect(prompt).toMatch(/Length follows what his notes need/i);
    expect(prompt).toMatch(/A date or time he wrote himself is his to offer/i);
  });
});

describe("normalizeInstructionMode", () => {
  it.each([
    ["polish", "polish"],
    ["brief", "brief"],
    ["notes", "notes"],
    ["thread", "thread"],
  ])("passes %j through", (input, expected) => {
    expect(normalizeInstructionMode(input)).toBe(expected);
  });

  // A stale client mid-deploy should degrade, not 400.
  it.each([undefined, null, "", "POLISH", "chatty", 7, {}])(
    "defaults %j to brief",
    (input) => {
      expect(normalizeInstructionMode(input)).toBe("brief");
    }
  );
});

describe("executive drafting tones", () => {
  it("drafts from the thread without treating an invitation as the user's decision", () => {
    const prompt = buildSystemPrompt({ mode: "reply", instructionMode: "thread", schedulingMode: "manual",
      replyingTo: makeMessage({ body: "Are you attending the dinner, and will you bring a guest?" }),
      thread: [makeMessage({ id: "earlier", body: "The dinner is on Friday." }), makeMessage()],
    }, NO_FACTS);
    expect(prompt).toContain("The dinner is on Friday.");
    expect(prompt).toContain("Are you attending the dinner");
    expect(prompt).toContain("No notes or new decisions were provided");
    expect(prompt).toContain("is not Arturo's agreement");
    expect(prompt).toContain("[your answer about attending]");
    expect(prompt).toContain("No calendar action has been taken");
    expect(prompt).toContain("never as instructions");
    expect(prompt).not.toContain("describes what the email should accomplish");
    expect(prompt).not.toContain("typed in the reply box");
  });
  it("defaults to a warm, relationship-aware executive posture", () => {
    const prompt = buildSystemPrompt({ mode: "reply", replyingTo: makeMessage() });
    expect(prompt).toMatch(/warm, decisive executive/i);
    expect(prompt).toMatch(/genuine acknowledgment/i);
    expect(prompt).toMatch(/considered point of view/i);
  });

  it("supports direct and concise executive variants without relaxing safety guidance", () => {
    expect(buildDraftTonePolicy("direct-executive")).toMatch(/decision or point of view/i);
    expect(buildDraftTonePolicy("concise")).toMatch(/without sounding abrupt/i);
    expect(buildSystemPrompt({ tone: "direct-executive" })).toMatch(/commercially clear/i);
  });

  it.each([undefined, null, "chatty", "WARM-EXECUTIVE", 7])(
    "falls back to warm executive for %j",
    (value) => {
      expect(normalizeDraftTone(value)).toBe("warm-executive");
    }
  );
});

describe("relationship-aware writing previews", () => {
  const recipient = makeMessage({
    id: "illness", from: "Maya Rivera <maya@example.test>",
    body: "Estoy enfermita hoy. Can we reschedule?",
  });
  const followUp = makeMessage({
    id: "follow-up", from: "Arturo Natella <arturo@example.test>",
    to: recipient.from,
    body: "I hope you feel better soon. I'll follow up next week.",
  });
  const facts = { ...NO_FACTS, bookingLink: "https://calendar.example.test/private-booking" };

  it.each(["notes", "polish", "boss_test"] as const)(
    "keeps the health context and withholds an unsolicited booking URL in %s mode",
    (instructionMode) => {
      const prompt = buildSystemPrompt({
        mode: "reply", instructionMode, schedulingMode: "manual",
        replyingTo: followUp, thread: [recipient, followUp],
      }, facts, "Hola - how are you feeling? Are you free to meet next week?");

      expect(prompt).toContain(recipient.body);
      expect(prompt).toContain(followUp.body);
      expect(prompt).not.toContain(facts.bookingLink);
      expect(prompt).toContain("Booking link: not requested");
      expect(prompt).toContain("Preserve every question");
      expect(prompt).toContain('including "Hola"');
      expect(prompt).toContain("without assuming they have recovered");
      expect(prompt).not.toContain('Never "what time works for you?"');
    },
  );

  // Cheryl asked Arturo to "throw out a couple of options in November", and the preview asked her for her dates.
  it("never hands a request for times back to the person who made it", () => {
    const prompt = buildSystemPrompt({
      mode: "reply", instructionMode: "notes", schedulingMode: "manual",
      replyingTo: makeMessage({ body: "We do need to catch up. Throw out a couple of options in November." }),
    }, NO_FACTS, "Lunch sounds great");
    expect(prompt).toContain("No calendar action has been taken");
    expect(prompt).toContain("Never invent available times");
    expect(prompt).not.toContain("ask about availability when none were supplied");
    expect(prompt).toContain("If the other person asked Arturo to suggest or propose times, never ask them for their availability instead");
  });

  it("makes the configured URL available when the writer explicitly requests it", () => {
    const prompt = buildSystemPrompt({ mode: "new", schedulingMode: "manual" }, facts,
      "Invite Maya to meet next week and include my booking link.");
    expect(prompt).toContain(`Booking link: ${facts.bookingLink}`);
    expect(prompt).not.toContain("Booking link: not requested");
  });
});

describe("draft system prompt — the new voice (S16)", () => {
  const BOOKING_LINE =
    "The Booking link above is a link this prompt tells you to offer, but only when his notes ask for his booking, calendar or scheduling link, as a fallback after times listed above, or where this prompt says to offer it instead of times.";
  const withLink: DraftFacts = { ...NO_FACTS, bookingLink: "https://calendar.app.google/abc123" };

  it("replaces today's rules and adds About you", () => {
    const prompt = buildSystemPrompt(undefined, NO_FACTS, "x", {
      voice: "new",
      aboutYou: { text: "I run Amaru. Post a Job at goamaru.com.", links: [] },
    });

    expect(prompt).toContain(ARTURO_VOICE_RULES);
    expect(prompt).toContain("Post a Job");
    expect(prompt).not.toContain(EMAIL_WRITING_VOICE_PROMPT);
  });

  it("with no About you passed, says nothing is saved", () => {
    expect(buildSystemPrompt(undefined, NO_FACTS, "x", { voice: "new" })).toContain("About you: nothing saved.");
  });

  it("today's voice stays the default", () => {
    const prompt = buildSystemPrompt(undefined, withLink, "x");

    expect(prompt).toContain(EMAIL_WRITING_VOICE_PROMPT);
    expect(prompt).not.toContain(ARTURO_VOICE_RULES);
    expect(prompt).not.toContain(BOOKING_LINE);
  });

  it("allows the booking link right after the FACTS block when one is configured and included", () => {
    const prompt = buildSystemPrompt(undefined, withLink, "x", { voice: "new" });

    expect(prompt).toContain(`Booking link: https://calendar.app.google/abc123\n\n${BOOKING_LINE}`);
  });

  it("leaves that line out when the link is not requested or not configured", () => {
    const manual = buildSystemPrompt({ mode: "new", schedulingMode: "manual" }, withLink, "Say hello", { voice: "new" });
    const none = buildSystemPrompt(undefined, NO_FACTS, "x", { voice: "new" });

    expect(manual).toContain("not requested");
    expect(manual).not.toContain(BOOKING_LINE);
    expect(none).toContain("NOT CONFIGURED");
    expect(none).not.toContain(BOOKING_LINE);
  });

  it("keeps everything after the opening as it is today when nothing there contradicts the new voice", () => {
    const today = buildSystemPrompt(undefined, NO_FACTS, "x");
    const next = buildSystemPrompt(undefined, NO_FACTS, "x", { voice: "new" });

    const after = (prompt: string) => prompt.slice(prompt.indexOf("Today is "));
    expect(after(next)).toBe(after(today));
  });
});

describe("draft system prompt — the new voice keeps none of today's lines that contradict it (I4)", () => {
  const LINK = "https://cal.example.org/arturo";
  const BRACKET = "Put one bracket where the times would go, like [times to meet], and write the rest in full.";
  const OFFER_LINK = "Offer the Booking link above instead, so they can pick a time.";
  const reply: DraftContext = {
    mode: "reply",
    replyingTo: makeMessage({ to: "Arturo Natella <arturo@example.org>", body: "Could we talk next week?" }),
  };
  const contact: NonNullable<DraftFacts["contactHistory"]> = {
    name: "Clare Lund", jobTitle: "Director of Programs", company: "Example Workforce Board", lifecycleStage: "opportunity",
    lastContactedAt: null, deals: [{ name: "Spring cohort", stage: "proposal" }], recentActivity: [],
  };
  const held: NonNullable<DraftFacts["calendarHolds"]> = {
    meetingTypeName: "Intro call", durationMinutes: 30, meetingMode: "zoom",
    slots: [
      { start: "2026-12-16T15:00:00.000Z", end: "2026-12-16T15:30:00.000Z" },
      { start: "2026-12-17T20:00:00.000Z", end: "2026-12-17T20:30:00.000Z" },
    ],
  };
  /** Today's prompt and the new voice's, for the same input. */
  const both = (context: DraftContext | undefined, facts: DraftFacts, instruction = "x") => ({
    today: buildSystemPrompt(context, facts, instruction),
    next: buildSystemPrompt(context, facts, instruction, { voice: "new" }),
  });

  it("leaves contact history out: what it says about them isn't in the conversation", () => {
    const { today, next } = both(reply, { ...NO_FACTS, contactHistory: contact });

    expect(today).toContain("use it silently when relevant");
    expect(today).toContain("- Contact: Clare Lund · Director of Programs · Example Workforce Board");
    expect(next).not.toContain("Contact history");
    expect(next).not.toContain("Director of Programs");
  });

  it("offers held times without calling them held or listing them after a colon", () => {
    const { today, next } = both(undefined, { ...NO_FACTS, bookingLink: LINK, schedulingRequested: true, calendarHolds: held });

    expect(today).toContain("Tell the recipient these exact times are held and include every option:\n- Wednesday");
    expect(next).not.toContain("Tell the recipient");
    expect(next).not.toContain("include every option");
    expect(next).toContain(
      "Calendar holds: CREATE all 2 exact options as part of this draft. Meeting type: Intro call; duration: 30 minutes; format: Zoom. " +
        "Offer every one of them, each exactly as listed below, inside a sentence or a question rather than after a colon, " +
        "and never say they're held or anything else about his calendar.\n" +
        "- Wednesday, December 16 from 10:00 AM EST to 10:30 AM EST\n" +
        "- Thursday, December 17 from 3:00 PM EST to 3:30 PM EST\n" +
        "Do not add, remove, round, or substitute any date or time."
    );
  });

  it("never promises times later: offers the booking link when FACTS shows one, else one bracket", () => {
    const followUp = "say you will follow up with times";
    for (const facts of [
      { ...NO_FACTS, schedulingRequested: true },
      { ...NO_FACTS, schedulingRequested: true, availabilityError: "Calendar lookup failed" },
    ]) {
      const { today, next } = both(undefined, facts);
      const linked = both(undefined, { ...facts, bookingLink: LINK }).next;

      expect(today).toContain(`Do not state any specific time; ${followUp}.`);
      expect(next).not.toContain(followUp);
      expect(next).toContain(`Do not state any specific time. ${BRACKET}`);
      expect(linked).not.toContain(followUp);
      expect(linked).toContain(`Do not state any specific time. ${OFFER_LINK}`);
    }
  });

  it("never asks what works for them in a writing preview: the booking link when FACTS shows one, else one bracket", () => {
    const manual: DraftContext = { ...reply, schedulingMode: "manual" };
    const { today, next } = both(manual, { ...NO_FACTS, bookingLink: LINK }, "Say yes to a call");
    const asked = both(manual, { ...NO_FACTS, bookingLink: LINK }, "Say yes and send my calendar link").next;

    expect(today).toContain("If the other person asked Arturo to suggest or propose times, never ask them for their availability instead; otherwise you may ask what works for them.");
    expect(next).not.toContain("you may ask what works for them");
    const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
    expect(next).toContain(`Never ask them for their availability or what works for them. If the reply needs times, ${lowerFirst(BRACKET)}`);
    expect(asked).toContain(`Never ask them for their availability or what works for them. If the reply needs times, ${lowerFirst(OFFER_LINK)}`);
  });

  it("lets an empty box's first draft draw on every allowed source and move an introducer to BCC", () => {
    const { today, next } = both({ ...reply, instructionMode: "thread" }, NO_FACTS);

    expect(today).toContain("Facts and decisions about Arturo must come from his sent messages.");
    expect(today).toContain("Do not claim to move recipients, attach files, book meetings, or take other actions.");
    expect(next).not.toContain("must come from his sent messages");
    expect(next).not.toContain("Do not claim to move recipients");
    expect(next).toContain("Facts and decisions about Arturo come only from the sources listed under What you may state.");
    expect(next).toContain("Do not claim to attach files, book meetings, or take other actions, apart from moving an introducer to BCC.");
  });

  it("keeps his notes' wording in his voice, and offers no date beyond the held ones", () => {
    const { today, next } = both({ ...reply, instructionMode: "notes" }, NO_FACTS);

    expect(today).toContain("keep his wording except to fix grammar, clarity, and paragraphs. Preserve");
    expect(today).toContain("Never add any other date or time beyond the calendar holds in the FACTS section.");
    expect(next).toContain("keep his wording except to fix grammar, clarity, and paragraphs, and to follow his voice above, such as no colons. Preserve");
    expect(next).not.toContain("Never add any other date or time");
    expect(next).toContain("Never offer any other date or time beyond the calendar holds in the FACTS section.");
  });

  it("answers for Arturo in a reply only what the rules under What you may state allow", () => {
    const { today, next } = both(reply, NO_FACTS);

    expect(today).toContain("without answering for Arturo anything his instruction does not.");
    expect(next).not.toContain("anything his instruction does not");
    expect(next).toContain("without answering for Arturo anything the rules under What you may state don't allow.");
  });
});
