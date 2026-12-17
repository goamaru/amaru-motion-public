// The new writer end to end on the made-up cases (S24), one per row of the
// scheduling table (§6). Only the model is scripted: what it reads and what it
// writes. The conversation, the read's checks, the calendar search, the draft's
// checks and fill, the availability check and the hold (a replay's dry run)
// are all real. Settings and meeting types are stand-ins, since they live in
// the database. Nothing reaches a real model, Google or a database: each of
// those records the attempt and throws, and every test checks none happened.
// Every address is made up, at example.org.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const script = vi.hoisted(() => ({
  reading: null as unknown,
  replies: [] as unknown[],
  calls: [] as string[],
  /** Each write call's messages, joined. */
  writes: [] as string[],
  /** Anything real the draft tried to reach. */
  reached: [] as string[],
}));
const reach = (what: string) => {
  script.reached.push(what);
  throw new Error(`${what} reached`);
};

vi.mock("@/lib/openai-responses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openai-responses")>()),
  completeOpenAIStructured: vi.fn(async (messages: Array<{ content: string }>, name: string) => {
    script.calls.push(name);
    if (name === "reply_reading") return { value: script.reading, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
    script.writes.push(messages.map((message) => message.content).join("\n---\n"));
    const next = script.replies.shift();
    if (!next) throw new Error("No scripted reply left");
    return { value: next, usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 } };
  }),
}));
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async (key: string, fallback = "") => (key === "default_booking_link" ? "https://cal.example.org/arturo" : fallback)),
  setSetting: vi.fn(),
}));
vi.mock("@/lib/meeting-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/meeting-types")>()),
  getMeetingTypeProfiles: vi.fn(async () => [
    {
      id: "intro-call", name: "Intro call", durationMinutes: 30, meetingMode: "zoom",
      bookingLink: "https://cal.example.org/arturo/intro", keywords: ["intro"], isDefault: true, enabled: true,
    },
    {
      id: "in-person", name: "In person", durationMinutes: 60, meetingMode: "in_person",
      bookingLink: "https://cal.example.org/arturo/lunch", keywords: ["lunch"], isDefault: false, enabled: true,
    },
  ]),
}));
vi.mock("@/lib/db", () => ({ query: vi.fn(async () => reach("database")), queryOne: vi.fn(async () => reach("database")), pool: {} }));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId: vi.fn(async () => reach("Google")), runAsUser: vi.fn() }));
vi.mock("googleapis", () => ({ google: { calendar: () => reach("Google"), auth: { OAuth2: class {} } } }));
// NextAuth stays unloaded; Motion knows its owner by MOTION_OWNER_EMAIL.
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));

import type { DraftContext } from "@/lib/draft-prompt";
import { runReplay } from "@/lib/draft-replay";
import type { ReplyReading } from "@/lib/draft-writer/read-pass";
import { SAMPLE_CASES } from "@/lib/draft-writer/sample-cases";
import type { WrittenReply } from "@/lib/draft-writer/write-pass";
import { writeReplyDraft } from "@/lib/draft-writer/write-reply-draft";

const INTRO_LINK = "https://cal.example.org/arturo/intro";
const LUNCH_LINK = "https://cal.example.org/arturo/lunch";
const NO_WINDOW = { from: null, to: null, timeFrom: null, timeTo: null, weekdays: [] };
const OFFER: WrittenReply = {
  before: "Hi there,\n\nGood to hear from you.",
  offer: "Could we do {{T1}} or {{T2}}? If neither works, pick any open time on my calendar at {{LINK}}",
  after: "Best,\nArturo",
};
/** The offer as Motion fills it with the usual week's first two options. */
const OFFERED =
  "Could we do Monday, Dec 14 at 10:15 AM EST or Tuesday, Dec 15 at 10:45 AM EST? If neither works, pick any open time on my calendar at " +
  INTRO_LINK;
const USUAL_OPTIONS = [
  { start: "2026-12-14T15:15:00.000Z", end: "2026-12-14T15:45:00.000Z" },
  { start: "2026-12-15T15:45:00.000Z", end: "2026-12-15T16:15:00.000Z" },
];

function reading(overrides: Partial<ReplyReading> = {}): ReplyReading {
  return {
    needs: "offer_times", notesRuleOutMeeting: false, meetingTypeId: "intro-call", proposed: [],
    window: NO_WINDOW, meal: null, inPerson: false, meetingWith: null, ...overrides,
  };
}

/** One made-up case drafted as the reply card asks for it, inside its replay. */
async function draft(id: string, read: ReplyReading, replies: WrittenReply[]) {
  const sample = SAMPLE_CASES.find((candidate) => candidate.id === id);
  if (!sample) throw new Error(`No made-up case ${id}`);
  const index = sample.thread.findIndex((message) => message.id === sample.replyingToId);
  const context: DraftContext = {
    mode: "reply",
    instructionMode: sample.notes ? "notes" : "thread",
    tone: "warm-executive",
    schedulingMode: "offer",
    replyingTo: sample.thread[index],
    thread: sample.thread.slice(0, index + 1),
  };
  script.reading = read;
  script.replies = [...replies];
  return runReplay({ asOf: new Date(sample.asOf), calendar: sample.calendar, holds: sample.holds ?? [] }, () =>
    writeReplyDraft({ notes: sample.notes, context, mayHold: true, signal: new AbortController().signal }));
}

beforeEach(() => {
  script.calls = [];
  script.writes = [];
  script.reached = [];
  vi.stubEnv("MOTION_OWNER_EMAIL", "arturo@example.org");
  vi.stubGlobal("fetch", vi.fn(async () => reach("the network")));
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  expect(script.reached).toEqual([]);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the new writer, end to end, one made-up case per row of the scheduling table (§6)", () => {
  it("\"Could you send some times?\": 2 options, then the link, and holds the options used", async () => {
    const result = await draft("send-times", reading(), [OFFER]);

    expect(script.calls).toEqual(["reply_reading", "reply_draft"]);
    expect(result.draft).toBe(`Hi there,\n\nGood to hear from you.\n\n${OFFERED}\n\nBest,\nArturo`);
    // The nearest option keeps the 3-business-day lead (D9): Wednesday Dec 9 to Monday Dec 14.
    expect(result.usedSlots).toEqual(USUAL_OPTIONS);
    expect(result.offer?.hold).toMatchObject({ prospect_name: "Jordan Ellis", prospect_email: "jordan@example.org", proposed_times: USUAL_OPTIONS });
    expect(result.offer).toMatchObject({ meetingMode: "zoom", bookingLink: INTRO_LINK });
    expect(result.notice).toBeUndefined();
    expect(result.attempts).toBe(1);
  });

  it("\"Could we do Tuesday at 2?\" when he's free: \"Tuesday at 2 works\", no link, and holds Tuesday 2:00", async () => {
    const result = await draft(
      "their-time-free",
      reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-15", time: "14:00" }] }),
      [{ before: "Hi Priya,", offer: "{{P1}} works on my end.", after: "Talk then,\nArturo" }],
    );

    expect(result.draft).toBe("Hi Priya,\n\nTuesday, Dec 15 at 2:00 PM EST works on my end.\n\nTalk then,\nArturo");
    expect(result.usedSlots).toEqual([{ start: "2026-12-15T19:00:00.000Z", end: "2026-12-15T19:30:00.000Z" }]);
    expect(result.offer?.hold).toMatchObject({ prospect_name: "Priya Raman", prospect_email: "priya@example.org" });
    expect(result.notice).toBeUndefined();
  });

  it("\"Could we do Tuesday at 2?\" when he's busy: the nearest other times, then the link", async () => {
    const result = await draft(
      "their-time-busy",
      reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-15", time: "14:00" }] }),
      [{ before: "Hi Marcus,", offer: "{{P1}} works on my end.", after: "" }, OFFER],
    );

    // Accepting the busy time fails the check, and the retry is told why.
    expect(result.attempts).toBe(2);
    expect(script.writes[1]).toContain("{{P1}} doesn't work for Arturo; don't accept it.");
    expect(result.usedSlots).toEqual([
      { start: "2026-12-16T19:30:00.000Z", end: "2026-12-16T20:00:00.000Z" },
      { start: "2026-12-17T19:00:00.000Z", end: "2026-12-17T19:30:00.000Z" },
    ]);
    expect(result.draft).toContain("Could we do Wednesday, Dec 16 at 2:30 PM EST or Thursday, Dec 17 at 2:00 PM EST?");
    expect(result.offer?.hold).toMatchObject({ prospect_email: "marcus@example.org" });
  });

  it("\"Could we do Saturday at 10?\": the nearest times inside his usual hours, then the link (S19)", async () => {
    const result = await draft(
      "their-time-outside",
      reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-12", time: "10:00" }] }),
      [OFFER],
    );

    expect(result.usedSlots).toEqual([
      { start: "2026-12-14T15:30:00.000Z", end: "2026-12-14T16:00:00.000Z" },
      { start: "2026-12-15T16:00:00.000Z", end: "2026-12-15T16:30:00.000Z" },
    ]);
    expect(result.draft).toContain("Could we do Monday, Dec 14 at 10:30 AM EST or Tuesday, Dec 15 at 11:00 AM EST?");
    expect(result.draft).not.toContain("Saturday");
    expect(result.offer?.hold).toMatchObject({ prospect_email: "elena@example.org" });
  });

  it("\"Wednesday at 10 works\", a time held for them: confirms it, holds nothing new, and the notice names it (S20)", async () => {
    const result = await draft(
      "picks-held-time",
      reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-16", time: "10:00" }] }),
      [{ before: "Hi Sam,", offer: "{{P1}} works, talk then.", after: "" }],
    );

    expect(result.draft).toBe("Hi Sam,\n\nWednesday, Dec 16 at 10:00 AM EST works, talk then.");
    expect(result.usedSlots).toEqual([]);
    expect(result.offer).toBeUndefined();
    expect(result.notice).toBe("Wednesday, Dec 16 at 10:00 AM EST is already held for them. Confirm it from Holds to send the invite.");
  });

  it("\"Can we move Thursday's call?\": new options, then the link, and the meeting is left alone", async () => {
    const result = await draft("move-meeting", reading({ needs: "move_meeting" }), [OFFER]);

    expect(result.usedSlots).toEqual(USUAL_OPTIONS);
    expect(result.draft).toContain(OFFERED);
    expect(result.offer?.hold).toMatchObject({ prospect_email: "nadia@example.org" });
    // The existing call, Thursday Dec 10 at 11:00 AM, isn't offered again.
    expect(script.writes[0]).not.toContain("Thursday, Dec 10");
  });

  it("\"None of those work\": new options, none of the earlier ones, then the link", async () => {
    const result = await draft("none-work", reading(), [OFFER]);

    const earlier = SAMPLE_CASES.find((sample) => sample.id === "none-work")?.holds?.[0].proposed_times.map(({ start }) => start);
    expect(earlier).toHaveLength(3);
    expect(result.usedSlots).toEqual(USUAL_OPTIONS);
    expect(result.usedSlots.some(({ start }) => earlier?.includes(start))).toBe(false);
    expect(result.offer?.hold).toMatchObject({ prospect_email: "owen@example.org" });
  });

  it("lunch: meal start times in person, each with an hour of travel either side (D7, D8)", async () => {
    const result = await draft(
      "lunch",
      reading({ meetingTypeId: "in-person", meal: "lunch", inPerson: true, window: { ...NO_WINDOW, from: "2026-12-14", to: "2026-12-18" } }),
      [OFFER],
    );

    expect(result.usedSlots).toEqual([
      { start: "2026-12-14T17:00:00.000Z", end: "2026-12-14T18:00:00.000Z" },
      { start: "2026-12-15T17:00:00.000Z", end: "2026-12-15T18:00:00.000Z" },
    ]);
    expect(result.offer).toMatchObject({ meetingMode: "in_person", bookingLink: LUNCH_LINK });
    expect(result.offer?.hold).toMatchObject({ prospect_email: "rosa@example.org" });
    // Wednesday's 1 PM workshop prep falls in the hour after lunch, so Thursday is the third option.
    expect(script.writes[0]).toContain("{{T3}} = Thursday, Dec 17 at 12:00 PM EST");
    expect(script.writes[0]).not.toContain("Wednesday, Dec 16");
  });

  it("his notes decline: no times, and nothing held", async () => {
    const result = await draft("notes-decline", reading({ notesRuleOutMeeting: true }), [
      { before: "Hi Ben,\n\nThanks for thinking of Amaru. Now isn't the right time for us.", offer: "", after: "" },
    ]);

    expect(result.reading.needs).toBe("none");
    expect(script.writes[0]).toContain("What the reply needs: no scheduling.");
    expect(script.writes[0]).not.toContain("{{T1}}");
    expect(result.usedSlots).toEqual([]);
    expect(result.offer).toBeUndefined();
    expect(result.notice).toBeUndefined();
  });

  it("notes about something else when the email asks to meet: his notes, then the meeting part (D12)", async () => {
    const result = await draft("notes-other", reading(), [{ ...OFFER, before: "Hi Dana,\n\nThank you for the deck." }]);

    expect(script.writes[0]).toContain("Thank her for the deck");
    expect(result.draft).toBe(`Hi Dana,\n\nThank you for the deck.\n\n${OFFERED}\n\nBest,\nArturo`);
    expect(result.usedSlots).toEqual(USUAL_OPTIONS);
    expect(result.offer?.hold).toMatchObject({ prospect_email: "dana@example.org" });
  });

  it("an introduction: 2 options, then the link, held for the person introduced (D12, I5)", async () => {
    const result = await draft("introduction", reading({ meetingWith: { name: "Grace", email: "grace@example.org" } }), [OFFER]);

    expect(result.usedSlots).toEqual(USUAL_OPTIONS);
    expect(result.offer?.hold).toMatchObject({ prospect_name: "Grace Kim", prospect_email: "grace@example.org", proposed_times: USUAL_OPTIONS });
    // The reply still answers Leo, who wrote.
    expect(script.writes[0]).toContain("Recipient's first name: Leo.");
  });

  it("an invitation to an event: no RSVP for him, and nothing held (S26)", async () => {
    const result = await draft("invitation", reading({ needs: "invitation", meetingTypeId: null }), [
      { before: "Hi Hannah,\n\nThank you for the invitation. [your answer about attending]", offer: "", after: "" },
    ]);

    expect(script.writes[0]).toContain("What the reply needs: an answer to an invitation, which is his alone to accept or decline.");
    expect(result.usedSlots).toEqual([]);
    expect(result.offer).toBeUndefined();
    expect(result.notice).toBeUndefined();
  });

  it("nothing about meeting: a normal reply, and nothing held", async () => {
    const result = await draft("no-meeting", reading({ needs: "none", meetingTypeId: null }), [
      { before: "Hi Tom,\n\nThank you for the kind words.", offer: "", after: "" },
    ]);

    expect(result.draft).toBe("Hi Tom,\n\nThank you for the kind words.");
    expect(result.usedSlots).toEqual([]);
    expect(result.offer).toBeUndefined();
    expect(result.notice).toBeUndefined();
  });

  it("fewer than 2 open times within reach: the link alone, nothing held, and the card says why (S12)", async () => {
    const result = await draft("full-calendar", reading(), [
      { before: "Hi Avery,", offer: "Pick any open time on my calendar at {{LINK}}", after: "" },
    ]);

    expect(result.draft).toBe(`Hi Avery,\n\nPick any open time on my calendar at ${INTRO_LINK}`);
    expect(result.usedSlots).toEqual([]);
    expect(result.offer).toBeUndefined();
    expect(result.notice).toBe("Your calendar has fewer than 2 open times in reach, so the draft offers your calendar link instead.");
  });
});
