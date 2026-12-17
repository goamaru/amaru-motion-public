import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftContext } from "@/lib/draft-prompt";
import type { WriterChoice } from "@/lib/draft-writer/pick-writer";
import type { ReplyReading } from "@/lib/draft-writer/read-pass";
import type { WriterResult } from "@/lib/draft-writer/write-reply-draft";
import type { MeetingTypeProfile } from "@/lib/meeting-types";
import type { Hold } from "@/lib/types";

const {
  buildSystemPrompt,
  createEmailMeetingDraft,
  decideAutomaticEmailHold,
  emailAsksForMeetingTimes,
  gatherDraftFacts,
  getAssistantConfig,
  getContactProfile,
  getMeetingTypeProfiles,
  loadAboutYou,
  loadWriterSettings,
  notesAskForMeetingTimes,
  streamAssistantText,
  writeReplyDraft,
} = vi.hoisted(() => ({
  buildSystemPrompt: vi.fn(),
  createEmailMeetingDraft: vi.fn(),
  decideAutomaticEmailHold: vi.fn(),
  emailAsksForMeetingTimes: vi.fn(),
  gatherDraftFacts: vi.fn(),
  getAssistantConfig: vi.fn(),
  getContactProfile: vi.fn(),
  getMeetingTypeProfiles: vi.fn(),
  loadAboutYou: vi.fn(),
  loadWriterSettings: vi.fn(),
  notesAskForMeetingTimes: vi.fn(),
  streamAssistantText: vi.fn(),
  writeReplyDraft: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/draft-writer/write-reply-draft", () => ({
  writeReplyDraft,
  DraftCheckError: class DraftCheckError extends Error {},
}));
vi.mock("@/lib/draft-writer/writer-settings", () => ({ loadWriterSettings, loadAboutYou }));
vi.mock("@/lib/assistant-config", () => ({ getAssistantConfig }));
// Today's path, mocked as ai-draft-hold-route.test.ts does. Its holds are that file's tests.
vi.mock("@/lib/assistant-provider", () => ({ completeAssistantText: vi.fn(), streamAssistantText }));
vi.mock("@/lib/ai-email-hold", () => ({ decideAutomaticEmailHold }));
vi.mock("@/lib/email-meeting-draft", () => ({ createEmailMeetingDraft }));
vi.mock("@/lib/email-scheduling-intent", () => ({ emailAsksForMeetingTimes, notesAskForMeetingTimes }));
vi.mock("@/lib/draft-prompt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/draft-prompt")>()),
  buildSystemPrompt,
  gatherDraftFacts,
}));
vi.mock("@/lib/meeting-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/meeting-types")>()),
  getMeetingTypeProfiles,
}));
vi.mock("@/lib/hubspot", () => ({ getContactProfile }));
vi.mock("@/lib/hold-suggestions", () => ({
  DEFAULT_BUSINESS_DAY_WINDOW: 5,
  DEFAULT_MIN_LEAD_BUSINESS_DAYS: 3,
  suggestCalendarHolds: vi.fn(),
}));
vi.mock("@/lib/hold-manager", () => ({
  createCalendarHold: vi.fn(),
  HoldValidationError: class HoldValidationError extends Error {},
}));

import { POST } from "@/app/api/draft/route";
import { DRAFT_NOTICE_HEADER, draftNoticeHeaders } from "@/lib/ai-draft-http";
import { runReplay } from "@/lib/draft-replay";
import { pickWriter } from "@/lib/draft-writer/pick-writer";
import { DraftCheckError } from "@/lib/draft-writer/write-reply-draft";

const TODAY = "Hi Dana, this is today's writer.";
const PLAIN = "Hi Dana,\n\nThanks for the deck. I'll read it this week.";
const S18 = "Meeting times need the OpenAI setup, so this draft has none. Review before sending.";
const CHECK_FAILED = "The AI's draft didn't pass Motion's checks. Your text is unchanged; try again.";
const ASK = "Great to meet you at the summit. Could we find time for a call next week?";
const PUT_HOLDS = "Offer in person lunch dates in November and put holds";
const asOf = new Date("2026-12-08T15:00:00.000Z");

const email = {
  id: "m1", threadId: "thread-1", from: "Dana Whitfield <dana@example.org>", to: "Arturo Natella <arturo@goamaru.com>",
  subject: "Intro call?", snippet: ASK, body: ASK, date: "2026-12-08T15:00:00.000Z", isRead: true, attachments: [],
};
/** An empty reply box on Dana's email that can keep holds, as the reply card sends it. */
const REPLY = {
  mode: "reply", instructionMode: "thread", schedulingMode: "offer",
  recipientHeader: "Dana Whitfield <dana@example.org>", replyingTo: email, thread: [email],
};

function draftRequest(body: { message?: string; context?: Record<string, unknown> }, signal?: AbortSignal): Request {
  return new Request("https://motion.test/api/draft", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
}
const reply = (context: Record<string, unknown> = {}, message = "", signal?: AbortSignal) =>
  draftRequest({ message, context: { ...REPLY, ...context } }, signal);

const textStream = (text: string) =>
  new ReadableStream<string>({ start(controller) { controller.enqueue(text); controller.close(); } });

function noticeOf(response: Response): string | null {
  const raw = response.headers.get(DRAFT_NOTICE_HEADER);
  return raw === null ? null : decodeURIComponent(raw);
}

const reading: ReplyReading = {
  needs: "none", notesRuleOutMeeting: false, meetingTypeId: null, proposed: [],
  window: { from: null, to: null, timeFrom: null, timeTo: null, weekdays: [] }, meal: null, inPerson: false, meetingWith: null,
};
function result(overrides: Partial<WriterResult> = {}): WriterResult {
  return {
    draft: PLAIN, reading, usedSlots: [], attempts: 1,
    timings: { readMs: 900, findMs: 0, writeMs: 1800, totalMs: 2700 }, usage: { inputTokens: 3000, outputTokens: 400 },
    ...overrides,
  };
}

const profile: MeetingTypeProfile = {
  id: "intro", name: "Intro call", durationMinutes: 60, meetingMode: "zoom",
  bookingLink: "https://calendly.com/example/intro", keywords: ["intro"], isDefault: true, enabled: true,
};
const HELD = [
  { start: "2026-12-16T17:00:00.000Z", end: "2026-12-16T18:00:00.000Z" },
  { start: "2026-12-17T17:30:00.000Z", end: "2026-12-17T18:30:00.000Z" },
];
const INTRO = "Hi Dana,\n\nGreat to meet you at the summit.";
const OFFER = "Could we have lunch Wednesday, Dec 16 at 12:00 PM EST or Thursday, Dec 17 at 12:30 PM EST?";
const OUTRO = "I'll bring the pilot numbers.";
const HELD_DRAFT = [INTRO, OFFER, OUTRO].join("\n\n");
const hold: Hold = {
  id: "hold-1", prospect_name: "Dana Whitfield", prospect_email: "dana@example.org", proposed_times: HELD,
  status: "pending", confirmed_time: null, google_event_ids: ["event-1", "event-2"], outreach_channel: "email",
  message_draft: HELD_DRAFT, expires_at: HELD[1].end, created_at: asOf.toISOString(), updated_at: asOf.toISOString(),
  source_thread_id: "thread-1", source_subject: "Intro call?",
};
// Dana asked for lunch: the writer meets in person though the profile is Zoom.
const heldResult = (notice?: string) => result({
  draft: HELD_DRAFT,
  offer: { intro: INTRO, text: OFFER, outro: OUTRO, hold, profile, meetingMode: "in_person", bookingLink: profile.bookingLink },
  usedSlots: HELD,
  ...(notice ? { notice } : {}),
});

beforeEach(() => {
  writeReplyDraft.mockReset().mockResolvedValue(result());
  // On, unless a test turns it off. In Settings it starts off.
  loadWriterSettings.mockReset().mockResolvedValue({ enabled: true, effort: "low" });
  loadAboutYou.mockReset().mockResolvedValue({ text: "I run Amaru in Boston.", links: [] });
  getAssistantConfig.mockReset().mockResolvedValue({ backend: "openai" });
  streamAssistantText.mockReset().mockImplementation(async () => textStream(TODAY));
  buildSystemPrompt.mockReset().mockReturnValue("SYSTEM");
  gatherDraftFacts.mockReset().mockResolvedValue({
    today: "Tuesday, December 8, 2026", timeZone: "America/New_York", bookingLink: "", availability: [], schedulingRequested: false,
  });
  getMeetingTypeProfiles.mockReset().mockResolvedValue([profile]);
  getContactProfile.mockReset().mockResolvedValue({ found: false });
  decideAutomaticEmailHold.mockReset().mockResolvedValue({ createHold: false, meetingType: null, reason: "No meeting" });
  emailAsksForMeetingTimes.mockReset().mockResolvedValue(false);
  notesAskForMeetingTimes.mockReset().mockResolvedValue(false);
  createEmailMeetingDraft.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/draft and the new writer's switch", () => {
  it.each([
    ["an empty reply box", {}, ""],
    ["notes for a reply", { instructionMode: "notes" }, "Thanks for the deck"],
    ["a brief for a reply", { instructionMode: "brief" }, "Say yes to the call"],
    ["a polish", { instructionMode: "polish" }, "thanks for the deck, talk soon"],
    ["a new email", { mode: "new", instructionMode: "notes" }, "Ask Dana for a call"],
    ["a forward", { mode: "forward", instructionMode: "notes" }, "FYI, see below"],
  ])("with the switch off, every request takes today's path: %s", async (_, context, message) => {
    loadWriterSettings.mockResolvedValue({ enabled: false, effort: "low" });
    // Even on another AI backend: writing without times, and saying why, is the new writer's.
    getAssistantConfig.mockResolvedValue({ backend: "vertex" });
    const res = await POST(reply(context, message));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(TODAY);
    expect(noticeOf(res)).toBeNull();
    expect(writeReplyDraft).not.toHaveBeenCalled();
    expect(streamAssistantText).toHaveBeenCalledOnce();
  });

  it("with the switch off, another AI backend still holds times as today", async () => {
    loadWriterSettings.mockResolvedValue({ enabled: false, effort: "low" });
    getAssistantConfig.mockResolvedValue({ backend: "vertex" });
    createEmailMeetingDraft.mockResolvedValue({ draft: "Reply and exact times", hold: { id: "today-hold" } });
    const res = await POST(reply({ instructionMode: "notes", schedulingMode: "requested" }, PUT_HOLDS));

    expect(await res.json()).toMatchObject({ hold: { id: "today-hold" } });
    expect(createEmailMeetingDraft).toHaveBeenCalledOnce();
    expect(writeReplyDraft).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty box", { instructionMode: "thread" }, "", ""],
    ["notes", { instructionMode: "notes" }, "Thanks for the deck", "Thanks for the deck"],
    ["a brief", { instructionMode: "brief" }, "Say yes to the call", "Say yes to the call"],
  ])("with the switch on, replies from %s take the new writer", async (_, context, message, notes) => {
    const req = reply(context, message);
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PLAIN);
    expect(noticeOf(res)).toBeNull();
    expect(writeReplyDraft).toHaveBeenCalledOnce();
    expect(writeReplyDraft).toHaveBeenCalledWith({
      notes,
      context: expect.objectContaining({ ...REPLY, ...context }),
      mayHold: true,
      signal: expect.any(AbortSignal),
      startedAt: expect.any(Number),
    });
    expect(writeReplyDraft.mock.calls[0][0].signal).toBe(req.signal);
    // Today's path never ran.
    expect(gatherDraftFacts).not.toHaveBeenCalled();
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it("counts the new writer's time from when the request came in (M3)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-10T15:00:00.000Z"));
      const cameIn = Date.now();
      // Reading the switch takes 3 s; the writer's clock started before it.
      loadWriterSettings.mockImplementationOnce(async () => {
        vi.setSystemTime(cameIn + 3_000);
        return { enabled: true, effort: "low" };
      });

      await POST(reply({ instructionMode: "thread" }, ""));

      expect(writeReplyDraft.mock.calls[0][0].startedAt).toBe(cameIn);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["polish", "boss_test"])("Polish and Check tone stay on today's path: %s", async (instructionMode) => {
    const res = await POST(reply({ instructionMode }, "thanks for the deck, talk soon"));

    expect(await res.text()).toBe(TODAY);
    expect(writeReplyDraft).not.toHaveBeenCalled();
  });

  it.each([
    ["a new email", { message: "Ask Dana for a call", context: { mode: "new", instructionMode: "notes" } }],
    ["a forward", { message: "FYI, see below", context: { mode: "forward", instructionMode: "notes", replyingTo: email } }],
    ["a request without context", { message: "Ask Dana for a call" }],
  ])("a new email or a forward stays on today's path: %s", async (_, body) => {
    const res = await POST(draftRequest(body));

    expect(await res.text()).toBe(TODAY);
    expect(noticeOf(res)).toBeNull();
    expect(writeReplyDraft).not.toHaveBeenCalled();
  });

  it("returns held drafts as JSON with intro, offer and outro", async () => {
    const notice = "Friday, Dec 11 at 10:00 AM EST is already held for them. Confirm it from Holds to send the invite.";
    writeReplyDraft.mockResolvedValue(heldResult(notice));
    const res = await POST(reply());

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get(DRAFT_NOTICE_HEADER)).toBe(draftNoticeHeaders(notice)[DRAFT_NOTICE_HEADER]);
    expect(await res.json()).toEqual({
      draft: HELD_DRAFT,
      hold: { id: "hold-1", status: "pending", proposedTimes: HELD, expiresAt: HELD[1].end },
      meetingType: {
        id: "intro", name: "Intro call", durationMinutes: 60, meetingMode: "in_person", bookingLink: profile.bookingLink,
      },
      emailIntro: INTRO,
      emailOffer: OFFER,
      emailOutro: OUTRO,
    });
  });

  it("returns other drafts as text with the note in the header", async () => {
    const notice = "No meeting times were added: your calendar couldn't be read. Review before sending.";
    writeReplyDraft.mockResolvedValue(result({ notice }));
    const res = await POST(reply());

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get(DRAFT_NOTICE_HEADER)).toBe(draftNoticeHeaders(notice)[DRAFT_NOTICE_HEADER]);
    expect(await res.text()).toBe(PLAIN);
  });

  it.each([
    ["notes in a box that can't keep holds", { instructionMode: "notes", schedulingMode: "manual" }, "Thanks", false],
    ["notes in a box that already has holds", { instructionMode: "notes", holdsInPlace: true }, "Thanks", false],
    ["notes in a box that can keep holds", { instructionMode: "notes", schedulingMode: "offer" }, "Thanks", true],
    ["notes that send no scheduling mode", { instructionMode: "notes", schedulingMode: undefined }, "Thanks", true],
    ["an empty box that can keep holds", {}, "", true],
    ["an empty box that already has holds", { holdsInPlace: true }, "", false],
  ])("may hold unless the box can't keep holds or already has some: %s", async (_, context, message, mayHold) => {
    await POST(reply(context, message));

    expect(writeReplyDraft).toHaveBeenCalledWith(expect.objectContaining({ mayHold }));
  });

  it.each([
    ["an empty box on an email that asks for times", {}, ""],
    ["notes that ask for holds", { instructionMode: "notes", schedulingMode: "requested" }, PUT_HOLDS],
  ])("on another AI backend, replies get no times and say why: %s", async (_, context, message) => {
    getAssistantConfig.mockResolvedValue({ backend: "vertex" });
    emailAsksForMeetingTimes.mockResolvedValue(true);
    const res = await POST(reply(context, message));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(TODAY);
    expect(noticeOf(res)).toBe(S18);
    expect(writeReplyDraft).not.toHaveBeenCalled();
    expect(emailAsksForMeetingTimes).not.toHaveBeenCalled();
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
    expect(buildSystemPrompt.mock.calls[0][0]).toMatchObject({ schedulingMode: "manual" });
  });

  it("returns 499 when the request is stopped", async () => {
    const stop = new AbortController();
    writeReplyDraft.mockImplementation(async () => {
      stop.abort();
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    const res = await POST(reply({}, "", stop.signal));

    expect(res.status).toBe(499);
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it("returns the check's message, and no draft from today's writer, when the draft fails Motion's checks", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    writeReplyDraft.mockRejectedValue(new DraftCheckError(CHECK_FAILED));
    const res = await POST(reply());

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: CHECK_FAILED });
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it.each([
    ["its code", Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" }), "ECONNREFUSED"],
    ["its status", Object.assign(new Error("Service unavailable"), { status: 503 }), "503"],
    ["nothing it can't name", "settings down", "unknown"],
  ])("uses today's writer, and logs %s, when the switch can't be read", async (_, failure, code) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    loadWriterSettings.mockRejectedValue(failure);
    const res = await POST(reply());

    expect(await res.text()).toBe(TODAY);
    expect(writeReplyDraft).not.toHaveBeenCalled();
    expect(logged.mock.calls).toEqual([[`[draft] writer settings unavailable, using today's writer error=${code}`]]);
  });

  it("a replay of today's writer takes today's path, whatever the switch says", async () => {
    const res = await runReplay({ asOf, writer: "old" }, () => POST(reply()));

    expect(await res.text()).toBe(TODAY);
    expect(writeReplyDraft).not.toHaveBeenCalled();
    expect(loadWriterSettings).not.toHaveBeenCalled();
  });

  it("a replay of the new writer takes it, whatever the switch says", async () => {
    loadWriterSettings.mockResolvedValue({ enabled: false, effort: "low" });
    const res = await runReplay({ asOf, writer: "new" }, () => POST(reply()));

    expect(await res.text()).toBe(PLAIN);
    expect(writeReplyDraft).toHaveBeenCalledOnce();
    expect(loadWriterSettings).not.toHaveBeenCalled();
  });
});

describe("new emails and forwards and the new voice", () => {
  const newEmail = (context: Record<string, unknown> = {}) =>
    draftRequest({ message: "Introduce Amaru", context: { mode: "new", instructionMode: "notes", ...context } });

  it("with the switch on, a new email is written in the new voice with About you", async () => {
    const res = await POST(newEmail());

    expect(await res.text()).toBe(TODAY);
    expect(writeReplyDraft).not.toHaveBeenCalled();
    expect(buildSystemPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "new" }), expect.anything(), "Introduce Amaru",
      { voice: "new", aboutYou: { text: "I run Amaru in Boston.", links: [] } },
    );
  });

  it("a forward gets the new voice too", async () => {
    await POST(newEmail({ mode: "forward" }));

    expect(buildSystemPrompt.mock.calls[0][3]).toMatchObject({ voice: "new" });
  });

  it("with the switch off, a new email keeps today's voice and never reads About you", async () => {
    loadWriterSettings.mockResolvedValue({ enabled: false, effort: "low" });
    await POST(newEmail());

    expect(buildSystemPrompt.mock.calls[0]).toHaveLength(3);
    expect(loadAboutYou).not.toHaveBeenCalled();
  });

  it("a polish keeps today's voice and never reads About you", async () => {
    await POST(newEmail({ instructionMode: "polish" }));

    expect(buildSystemPrompt.mock.calls[0]).toHaveLength(3);
    expect(loadAboutYou).not.toHaveBeenCalled();
  });

  it("when About you can't be read, that request uses today's voice and logs one coded line", async () => {
    const error = Object.assign(new Error("secret About you text and a token"), { code: "ECONNRESET" });
    loadAboutYou.mockRejectedValue(error);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST(newEmail());

    expect(await res.text()).toBe(TODAY);
    expect(buildSystemPrompt.mock.calls[0]).toHaveLength(3);
    expect(logged.mock.calls).toEqual([["[draft] About you unavailable, using today's voice error=ECONNRESET"]]);
  });
});

describe("pickWriter", () => {
  const replyTo = (overrides: Partial<DraftContext> = {}): DraftContext => ({
    mode: "reply", instructionMode: "notes", ...overrides,
  });

  it.each<{ label: string; enabled?: boolean; backend?: string; context: DraftContext | undefined; choice: WriterChoice }>([
    { label: "the switch off", enabled: false, context: replyTo(), choice: { writer: "old", newVoice: false } },
    { label: "a new email", context: { mode: "new", instructionMode: "notes" }, choice: { writer: "old", newVoice: true } },
    { label: "a forward", context: { mode: "forward", instructionMode: "notes" }, choice: { writer: "old", newVoice: true } },
    { label: "no context", context: undefined, choice: { writer: "old", newVoice: true } },
    // Polish and Check tone keep today's writer as it is, whatever the email (spec non-goals).
    { label: "a polish of a new email", context: { mode: "new", instructionMode: "polish" }, choice: { writer: "old", newVoice: false } },
    { label: "a tone check of a forward", context: { mode: "forward", instructionMode: "boss_test" }, choice: { writer: "old", newVoice: false } },
    { label: "a polish", context: replyTo({ instructionMode: "polish" }), choice: { writer: "old", newVoice: false } },
    { label: "a tone check", context: replyTo({ instructionMode: "boss_test" }), choice: { writer: "old", newVoice: false } },
    {
      label: "a reply on another AI backend", backend: "vertex", context: replyTo(),
      choice: { writer: "old", newVoice: true, forceManual: true, notice: S18 },
    },
    { label: "a reply", context: replyTo(), choice: { writer: "new", mayHold: true } },
  ])("picks for $label", async ({ enabled = true, backend = "openai", context, choice }) => {
    loadWriterSettings.mockResolvedValue({ enabled, effort: "low" });
    getAssistantConfig.mockResolvedValue({ backend });

    expect(await pickWriter(context)).toEqual(choice);
  });

  it("a replay of the new writer still keeps new emails on today's writer", async () => {
    loadWriterSettings.mockResolvedValue({ enabled: false, effort: "low" });
    const choice = await runReplay({ asOf, writer: "new" }, () => pickWriter({ mode: "new", instructionMode: "notes" }));

    expect(choice).toEqual({ writer: "old", newVoice: true });
  });
});
