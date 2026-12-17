import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { Conversation } from "@/lib/draft-writer/conversation";
import type { FilledReply, FillResult } from "@/lib/draft-writer/fill-and-check";
import type { TimesPlan } from "@/lib/draft-writer/find-times";
import type { ReplyReading } from "@/lib/draft-writer/read-pass";
import type { TheirTimeCheck } from "@/lib/draft-writer/their-times";
import type { WrittenReply } from "@/lib/draft-writer/write-pass";
import type { DraftContext } from "@/lib/draft-prompt";
import type { FullMessage } from "@/lib/google-gmail";
import type { MeetingTypeProfile } from "@/lib/meeting-types";
import type { Hold } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  timeZone: vi.fn(),
  profiles: vi.fn(),
  getSetting: vi.fn(),
  aboutYou: vi.fn(),
  writerSettings: vi.fn(),
  conversation: vi.fn(),
  read: vi.fn(),
  plan: vi.fn(),
  write: vi.fn(),
  fill: vi.fn(),
  listHolds: vi.fn(),
  createHold: vi.fn(),
  checkAvailability: vi.fn(),
}));

vi.mock("@/lib/calendar-busy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-busy")>()),
  getSchedulingTimeZone: mocks.timeZone,
}));
vi.mock("@/lib/settings", () => ({ getSetting: mocks.getSetting }));
vi.mock("@/lib/meeting-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/meeting-types")>()),
  getMeetingTypeProfiles: mocks.profiles,
}));
vi.mock("@/lib/draft-writer/writer-settings", () => ({
  loadAboutYou: mocks.aboutYou,
  loadWriterSettings: mocks.writerSettings,
}));
// meetingPerson stays real: it checks the read pass's person against the thread's addresses.
vi.mock("@/lib/draft-writer/conversation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/draft-writer/conversation")>()),
  buildConversation: mocks.conversation,
}));
vi.mock("@/lib/auth-guard", () => ({ motionOwnerEmail: () => "arturo@example.org" }));
vi.mock("@/lib/draft-writer/read-pass", () => ({ readReply: mocks.read }));
vi.mock("@/lib/draft-writer/find-times", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/draft-writer/find-times")>()),
  planTimes: mocks.plan,
}));
vi.mock("@/lib/draft-writer/write-pass", () => ({ writeReply: mocks.write }));
// The stray check and linksIn stay real: attempt 3's problems come from them.
vi.mock("@/lib/draft-writer/fill-and-check", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/draft-writer/fill-and-check")>()),
  fillReply: mocks.fill,
}));
vi.mock("@/lib/hold-manager", () => ({
  listHoldsForReply: mocks.listHolds,
  createCalendarHold: mocks.createHold,
  HoldValidationError: class HoldValidationError extends Error {},
}));
vi.mock("@/lib/hold-availability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hold-availability")>()),
  checkHoldAvailability: mocks.checkAvailability,
}));

import { runReplay, type ReplayReport } from "@/lib/draft-replay";
import { DraftCheckError, DraftTimeoutError, writeReplyDraft, type WriterInput } from "@/lib/draft-writer/write-reply-draft";
import { OpenAIRequestError } from "@/lib/openai-responses";
import { HoldAvailabilityChanged } from "@/lib/hold-availability";
import { BOOKING_LINK_KEY, DRAFT_VOICE_EXAMPLES_KEY } from "@/lib/settings-helpers";

const TZ = "America/New_York";
const EMAIL = "Great to meet you at the summit. Could we find time for a call?";
const CHECK_FAILED = "The AI's draft didn't pass Motion's checks. Your text is unchanged; try again.";
const profile: MeetingTypeProfile = {
  id: "intro", name: "Intro call", durationMinutes: 30, meetingMode: "zoom",
  bookingLink: "https://calendly.com/example/intro", keywords: ["intro"], isDefault: true, enabled: true,
};
const ABOUT_YOU = {
  text: "I started Amaru to help people find work they're proud of.",
  links: [{ label: "Post a Job", url: "https://goamaru.com/post-a-job" }],
};
const readUsage = { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 };
const writeUsage = { input_tokens: 2000, output_tokens: 300, total_tokens: 2300 };

const message = (overrides: Partial<FullMessage> = {}): FullMessage => ({
  id: "m1", threadId: "thread-1", from: "Dana Whitfield <dana@example.org>", to: "Arturo Natella <arturo@goamaru.com>",
  subject: "Intro call?", snippet: EMAIL, body: EMAIL, date: "2026-12-08T15:00:00.000Z", isRead: true, attachments: [],
  ...overrides,
});
const replyContext = (overrides: Partial<DraftContext> = {}): DraftContext => ({
  mode: "reply", instructionMode: "thread", replyingTo: message(), thread: [message()], ...overrides,
});
const conversation = (recipient = { name: "Dana Whitfield", email: "dana@example.org" }): Conversation => ({
  subject: "Intro call?",
  threadId: "thread-1",
  messages: [{
    id: "m1", from: "Dana Whitfield <dana@example.org>", to: "Arturo Natella <arturo@goamaru.com>", cc: "",
    date: "2026-12-08T15:00:00.000Z", mine: false, answering: true, text: EMAIL,
  }],
  recipient,
  allText: `Intro call?\n\n${EMAIL}`,
});
function reading(overrides: Partial<ReplyReading> = {}): ReplyReading {
  return {
    needs: "offer_times", notesRuleOutMeeting: false, meetingTypeId: "intro", proposed: [],
    window: { from: null, to: null, timeFrom: null, timeTo: null, weekdays: [] }, meal: null, inPerson: false, meetingWith: null,
    ...overrides,
  };
}

// Wednesday, Dec 16 at 10:00 AM EST; Thursday, Dec 17 at 3:00 PM EST; Friday, Dec 18 at 11:00 AM EST.
const T1 = { ref: "T1" as const, start: "2026-12-16T15:00:00.000Z", end: "2026-12-16T15:30:00.000Z" };
const T2 = { ref: "T2" as const, start: "2026-12-17T20:00:00.000Z", end: "2026-12-17T20:30:00.000Z" };
const T3 = { ref: "T3" as const, start: "2026-12-18T16:00:00.000Z", end: "2026-12-18T16:30:00.000Z" };
const USED = [{ start: T1.start, end: T1.end }, { start: T2.start, end: T2.end }];
function timesPlan(overrides: Partial<TimesPlan> = {}): TimesPlan {
  return {
    profile, meetingMode: "zoom", bookingLink: profile.bookingLink, theirTimes: [], options: [T1, T2, T3], linkOnly: false,
    ...overrides,
  };
}
const theirTime = (status: TheirTimeCheck["status"]): TheirTimeCheck => ({ ref: "P1", start: T1.start, end: T1.end, status });

const written = (before: string, offer = "", after = ""): WrittenReply => ({ before, offer, after });
const BEFORE = "Hi Dana,\n\nGreat to meet you at the summit.";
const MARKED = written(BEFORE, "Could we do {{T1}} or {{T2}}? If neither works, pick any open time on my calendar at {{LINK}}.");
const OFFER = "Could we do Wednesday, Dec 16 at 10:00 AM EST or Thursday, Dec 17 at 3:00 PM EST? If neither works, pick any open time on my calendar at https://calendly.com/example/intro.";
function passed(parts: Partial<FilledReply> = {}): FillResult {
  const before = parts.before ?? BEFORE;
  const offer = parts.offer ?? "";
  const after = parts.after ?? "";
  return {
    ok: true,
    filled: { before, offer, after, draft: [before, offer, after].filter(Boolean).join("\n\n"), usedOptions: [], ...parts },
  };
}
const failed = (...problems: string[]): FillResult => ({ ok: false, problems });
const heldOffer = () => passed({ offer: OFFER, usedOptions: [T1, T2] });

const hold: Hold = {
  id: "hold-1", prospect_name: "Dana Whitfield", prospect_email: "dana@example.org", proposed_times: USED,
  status: "pending", confirmed_time: null, google_event_ids: ["event-1", "event-2"], outreach_channel: "email",
  message_draft: "draft", expires_at: T2.end, created_at: "2026-12-09T15:00:00.000Z", updated_at: "2026-12-09T15:00:00.000Z",
  source_thread_id: "thread-1", source_subject: "Intro call?",
};

const HOLD_FAILED = "No meeting times were added: Motion couldn't hold the times on your calendar. Try Write with AI again.";
const NO_LINK_NOTICE = "Motion couldn't find 2 open times to offer and this meeting type has no calendar link, so the draft offers no times.";
// Shaped like a Google client error: its message, request and response all carry the sign-in token.
const googleError = () => Object.assign(new Error("invalid_grant: refresh_token=1//secret-token was rejected"), {
  code: "401",
  status: 401,
  config: { headers: { Authorization: "Bearer ya29.secret-token" }, data: "refresh_token=1//secret-token" },
  response: { status: 401, data: { error: "invalid_grant", error_description: "secret-token expired" } },
});

let controller: AbortController;
let info: MockInstance;
const draftInput = (overrides: Partial<WriterInput> = {}): WriterInput => ({
  notes: "", context: replyContext(), mayHold: true, signal: controller.signal, ...overrides,
});

/** Silences the console and gives back everything printed to it, errors written out in full. */
function captureConsole(): () => string {
  const spies: MockInstance[] = [
    info,
    ...(["log", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {})),
  ];
  return () => spies
    .flatMap((spy) => spy.mock.calls.flat())
    .map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: 10 })))
    .join("\n");
}

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset());
  controller = new AbortController();
  mocks.timeZone.mockResolvedValue(TZ);
  mocks.profiles.mockResolvedValue([profile]);
  mocks.getSetting.mockImplementation(async (key: string) =>
    key === BOOKING_LINK_KEY ? " https://cal.example.com/default " : key === DRAFT_VOICE_EXAMPLES_KEY ? "Example voice email." : "");
  mocks.aboutYou.mockResolvedValue(ABOUT_YOU);
  mocks.writerSettings.mockResolvedValue({ enabled: true, effort: "low" });
  mocks.conversation.mockReturnValue(conversation());
  mocks.read.mockResolvedValue({ reading: reading(), usage: readUsage });
  mocks.plan.mockResolvedValue(timesPlan());
  mocks.write.mockResolvedValue({ reply: MARKED, usage: writeUsage });
  mocks.fill.mockReturnValue(heldOffer());
  mocks.listHolds.mockResolvedValue([]);
  mocks.createHold.mockResolvedValue(hold);
  mocks.checkAvailability.mockResolvedValue(undefined);
  info = vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("writeReplyDraft", () => {
  it("a reply with no meeting reads, writes once and holds nothing", async () => {
    mocks.read.mockResolvedValue({ reading: reading({ needs: "none" }), usage: readUsage });
    mocks.write.mockResolvedValue({ reply: written(BEFORE), usage: writeUsage });
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput());

    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ times: { kind: "none" } }));
    expect(mocks.listHolds).not.toHaveBeenCalled();
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
    expect(result.offer).toBeUndefined();
    expect(result.notice).toBeUndefined();
    expect(result.draft).toBe(BEFORE);
    expect(result.usedSlots).toEqual([]);
    expect(result.attempts).toBe(1);
  });

  it("offered times are filled, re-checked, held with the email thread, and returned as the offer", async () => {
    const result = await writeReplyDraft(draftInput());

    const holdInput = {
      prospect_name: "Dana Whitfield", prospect_email: "dana@example.org", proposed_times: USED, meeting_mode: "zoom",
      outreach_channel: "email", message_draft: `${BEFORE}\n\n${OFFER}`, source_thread_id: "thread-1", source_subject: "Intro call?",
    };
    expect(mocks.listHolds).toHaveBeenCalledWith({ threadId: "thread-1", email: "dana@example.org" });
    expect(mocks.plan).toHaveBeenCalledWith(expect.objectContaining({
      reading: reading(), profiles: [profile], defaultBookingLink: "https://cal.example.com/default",
      conversationText: conversation().allText, timeZone: TZ, heldForThem: [],
    }));
    expect(mocks.fill).toHaveBeenCalledWith(MARKED, { kind: "plan", plan: timesPlan() }, TZ, expect.anything());
    expect(mocks.checkAvailability).toHaveBeenCalledWith(holdInput);
    expect(mocks.createHold).toHaveBeenCalledWith(holdInput, controller.signal);
    expect(mocks.checkAvailability.mock.invocationCallOrder[0]).toBeLessThan(mocks.createHold.mock.invocationCallOrder[0]);
    expect(result.draft).toBe(`${BEFORE}\n\n${OFFER}`);
    expect(result.offer).toEqual({
      intro: BEFORE, text: OFFER, outro: "", hold, profile, meetingMode: "zoom", bookingLink: profile.bookingLink,
    });
    expect(result.usedSlots).toEqual(USED);
    expect(result.notice).toBeUndefined();
    expect(result.attempts).toBe(1);
  });

  it("a failed check retries once with the problems named", async () => {
    const first = written("Hi Dana,", "Could we do {{T1}} or 3pm?");
    const problems = ['"3pm" isn\'t one of the times given. Offer times only by marker.', "Add {{LINK}} after the times."];
    mocks.write
      .mockResolvedValueOnce({ reply: first, usage: writeUsage })
      .mockResolvedValueOnce({ reply: written(BEFORE, "Could we do {{T1}} or {{T2}}? Or pick a time at {{LINK}}."), usage: writeUsage });
    mocks.fill.mockReturnValueOnce(failed(...problems)).mockReturnValueOnce(heldOffer());

    const result = await writeReplyDraft(draftInput());

    expect(mocks.write).toHaveBeenCalledTimes(2);
    expect(mocks.write.mock.calls[0][0].problems).toBeUndefined();
    expect(mocks.write.mock.calls[0][0].previous).toBeUndefined();
    expect(mocks.write.mock.calls[1][0]).toEqual(expect.objectContaining({
      problems, previous: first, times: { kind: "plan", plan: timesPlan() },
    }));
    expect(result.attempts).toBe(2);
    expect(mocks.createHold).toHaveBeenCalledTimes(1);
  });

  it("two failed checks give a draft without times and say why", async () => {
    const second = written(
      "Hi Dana,\n\nGreat to meet you. Does Monday work?",
      "Could we do {{T1}} or 4pm Friday? If neither works, pick any open time at {{LINK}}.",
      "More about us at https://example.com/about",
    );
    const withoutTimes = "Hi Dana,\n\nGreat to meet you. Let's find a time [times to meet].";
    mocks.write
      .mockResolvedValueOnce({ reply: written("Hi Dana,", "Could we do {{T1}} or 3pm?"), usage: writeUsage })
      .mockResolvedValueOnce({ reply: second, usage: writeUsage })
      .mockResolvedValueOnce({ reply: written(withoutTimes), usage: writeUsage });
    mocks.fill
      .mockReturnValueOnce(failed('"3pm" isn\'t one of the times given. Offer times only by marker.'))
      .mockReturnValueOnce(failed('"Monday" isn\'t a day the conversation mentions. Offer days only by marker.'))
      .mockReturnValueOnce(passed({ before: withoutTimes }));

    const result = await writeReplyDraft(draftInput());

    const unavailable = { kind: "unavailable", reason: "the AI's times didn't pass Motion's check" };
    expect(mocks.write).toHaveBeenCalledTimes(3);
    const third = mocks.write.mock.calls[2][0];
    expect(third.times).toEqual(unavailable);
    // Only attempt 2's before and after count, in words that name no marker.
    expect(third.problems).toEqual([
      '"Monday" isn\'t a day the conversation or his notes mention. Leave it out.',
      'The link "https://example.com/about" isn\'t one Arturo shares. Use only a link from About you or his notes.',
    ]);
    expect(third.previous).toBeUndefined();
    expect(mocks.fill.mock.calls[2][1]).toEqual(unavailable);
    expect(result.notice).toBe("No meeting times were added: the AI's times didn't pass Motion's check. Review before sending.");
    expect(result.draft).toBe(withoutTimes);
    expect(result.offer).toBeUndefined();
    expect(result.usedSlots).toEqual([]);
    expect(result.attempts).toBe(3);
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("a plain reply that fails twice is an error", async () => {
    mocks.read.mockResolvedValue({ reading: reading({ needs: "none" }), usage: readUsage });
    mocks.fill.mockReturnValue(failed("Leave the offer paragraph empty; no times can be offered here."));

    const drafting = writeReplyDraft(draftInput());

    await expect(drafting).rejects.toBeInstanceOf(DraftCheckError);
    await expect(drafting).rejects.toThrow(CHECK_FAILED);
    expect(mocks.write).toHaveBeenCalledTimes(2);
    expect(mocks.write.mock.calls[1][0].times).toEqual({ kind: "none" });
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("a third failure is an error, never a draft that breaks the rules", async () => {
    mocks.fill.mockReturnValue(failed('"3pm" isn\'t one of the times given. Offer times only by marker.'));

    const drafting = writeReplyDraft(draftInput());

    await expect(drafting).rejects.toBeInstanceOf(DraftCheckError);
    await expect(drafting).rejects.toThrow(CHECK_FAILED);
    expect(mocks.write).toHaveBeenCalledTimes(3);
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("a calendar change before holding drops the offer and says why", async () => {
    mocks.fill.mockReturnValue(passed({ offer: OFFER, after: "Looking forward to it.", usedOptions: [T1, T2] }));
    mocks.checkAvailability.mockRejectedValue(
      new HoldAvailabilityChanged("Calendar availability changed. Find new times before creating holds."),
    );

    const result = await writeReplyDraft(draftInput());

    expect(result.draft).toBe(`${BEFORE}\n\nLooking forward to it.`);
    expect(result.notice).toBe(
      "No meeting times were added: your calendar changed while the draft was being written. Try Write with AI again.",
    );
    expect(result.offer).toBeUndefined();
    expect(result.usedSlots).toEqual([]);
    expect(mocks.createHold).not.toHaveBeenCalled();
    // A calendar change is an outcome, not a failure: no error code in the log.
    expect(String(info.mock.calls[0][0])).not.toContain("error=");
  });

  it("a re-check the calendar refuses keeps the draft without times and logs only the error's code", async () => {
    const printed = captureConsole();
    mocks.fill.mockReturnValue(passed({ offer: OFFER, after: "Looking forward to it.", usedOptions: [T1, T2] }));
    mocks.checkAvailability.mockRejectedValue(googleError());

    const result = await writeReplyDraft(draftInput());

    expect(result.draft).toBe(`${BEFORE}\n\nLooking forward to it.`);
    expect(result.notice).toBe(HOLD_FAILED);
    expect(result.offer).toBeUndefined();
    expect(result.usedSlots).toEqual([]);
    expect(mocks.createHold).not.toHaveBeenCalled();
    expect(String(info.mock.calls[0][0])).toMatch(/ held=0 .* error=401$/);
    expect(printed()).toContain("[draft-writer]");
    expect(printed()).not.toContain("secret");
  });

  it("a hold the calendar won't create keeps the draft without times and logs only the error's code", async () => {
    const printed = captureConsole();
    mocks.fill.mockReturnValue(passed({ offer: OFFER, after: "Looking forward to it.", usedOptions: [T1, T2] }));
    mocks.createHold.mockRejectedValue(googleError());

    const result = await writeReplyDraft(draftInput());

    expect(mocks.checkAvailability).toHaveBeenCalledTimes(1);
    expect(result.draft).toBe(`${BEFORE}\n\nLooking forward to it.`);
    expect(result.notice).toBe(HOLD_FAILED);
    expect(result.offer).toBeUndefined();
    expect(result.usedSlots).toEqual([]);
    expect(String(info.mock.calls[0][0])).toMatch(/ held=0 .* error=401$/);
    expect(printed()).toContain("[draft-writer]");
    expect(printed()).not.toContain("secret");
  });

  it("stopping while the hold is made rethrows instead of keeping the draft", async () => {
    mocks.createHold.mockImplementation(async (_input: unknown, signal: AbortSignal) => {
      controller.abort();
      signal.throwIfAborted();
    });

    await expect(writeReplyDraft(draftInput())).rejects.toMatchObject({ name: "AbortError" });
    expect(info).not.toHaveBeenCalled();
  });

  it("holds every time the draft uses: the offered times, then their free time", async () => {
    const free: TheirTimeCheck = { ref: "P1", start: "2026-12-15T19:00:00.000Z", end: "2026-12-15T19:30:00.000Z", status: "free" };
    mocks.plan.mockResolvedValue(timesPlan({ theirTimes: [free] }));
    mocks.fill.mockReturnValue(passed({ offer: OFFER, usedOptions: [T1, T2], accepted: free }));

    const result = await writeReplyDraft(draftInput());

    const all = [...USED, { start: free.start, end: free.end }];
    expect(mocks.checkAvailability).toHaveBeenCalledWith(expect.objectContaining({ proposed_times: all }));
    expect(mocks.createHold).toHaveBeenCalledWith(expect.objectContaining({ proposed_times: all }), controller.signal);
    expect(result.usedSlots).toEqual(all);
  });

  it("their free time is held; a time already held for them is confirmed without a new hold", async () => {
    mocks.read.mockResolvedValue({
      reading: reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-16", time: "10:00" }] }),
      usage: readUsage,
    });
    const free = theirTime("free");
    // A meal is held in person even when the meeting type is a call.
    mocks.plan.mockResolvedValue(timesPlan({ options: [], theirTimes: [free], meetingMode: "in_person" }));
    mocks.fill.mockReturnValue(passed({ offer: "Wednesday, Dec 16 at 10:00 AM EST works for me.", accepted: free }));

    const accepted = await writeReplyDraft(draftInput());

    expect(mocks.checkAvailability).toHaveBeenCalledWith(expect.objectContaining({ proposed_times: [{ start: T1.start, end: T1.end }] }));
    expect(mocks.createHold).toHaveBeenCalledWith(
      expect.objectContaining({ proposed_times: [{ start: T1.start, end: T1.end }], meeting_mode: "in_person" }),
      controller.signal,
    );
    expect(accepted.offer).toEqual(expect.objectContaining({
      hold, meetingMode: "in_person", text: "Wednesday, Dec 16 at 10:00 AM EST works for me.",
    }));
    expect(accepted.usedSlots).toEqual([{ start: T1.start, end: T1.end }]);
    expect(accepted.notice).toBeUndefined();

    mocks.checkAvailability.mockClear();
    mocks.createHold.mockClear();
    const alreadyHeld: TheirTimeCheck = { ...theirTime("held_for_them"), holdId: "hold-0" };
    mocks.plan.mockResolvedValue(timesPlan({ options: [], theirTimes: [alreadyHeld] }));
    mocks.fill.mockReturnValue(passed({ offer: "Wednesday, Dec 16 at 10:00 AM EST works on my end.", accepted: alreadyHeld }));

    const confirmed = await writeReplyDraft(draftInput());

    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
    expect(confirmed.offer).toBeUndefined();
    expect(confirmed.usedSlots).toEqual([]);
    expect(confirmed.draft).toBe(`${BEFORE}\n\nWednesday, Dec 16 at 10:00 AM EST works on my end.`);
    expect(confirmed.notice).toBe(
      "Wednesday, Dec 16 at 10:00 AM EST is already held for them. Confirm it from Holds to send the invite.",
    );
  });

  it("notes that rule out meeting get no times and no holds", async () => {
    mocks.read.mockResolvedValue({ reading: reading({ needs: "none", notesRuleOutMeeting: true }), usage: readUsage });
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput({ notes: "Decline politely, not now." }));

    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ times: { kind: "none" }, notes: "Decline politely, not now." }));
    expect(mocks.listHolds).not.toHaveBeenCalled();
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
    expect(result.notice).toBeUndefined();
  });

  it("with holds already in the draft, no new times are offered or held", async () => {
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput({ mayHold: false, context: replyContext({ holdsInPlace: true }) }));

    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ times: { kind: "kept" } }));
    expect(mocks.fill).toHaveBeenCalledWith(expect.anything(), { kind: "kept" }, TZ, expect.anything());
    expect(mocks.listHolds).not.toHaveBeenCalled();
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
    expect(result.notice).toBeUndefined();
  });

  it("a box that can't keep holds gets no times", async () => {
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput({ mayHold: false }));

    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({
      times: { kind: "unavailable", reason: "this box can't keep calendar holds" },
    }));
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
    expect(result.notice).toBeUndefined();
  });

  it("an address with no email gets no times and says why", async () => {
    mocks.conversation.mockReturnValue(conversation({ name: "", email: "" }));
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput());

    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({
      times: { kind: "unavailable", reason: "Motion couldn't tell who the meeting is with" },
    }));
    expect(result.notice).toBe("No meeting times were added: Motion couldn't tell who the meeting is with. Review before sending.");
    expect(mocks.listHolds).not.toHaveBeenCalled();
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("a calendar that can't be read gives a draft without times and says why", async () => {
    mocks.plan.mockRejectedValue(Object.assign(new Error("invalid_grant refresh_token=1//secret-token"), { code: 401 }));
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput());

    const unavailable = { kind: "unavailable", reason: "your calendar couldn't be read" };
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ times: unavailable }));
    expect(mocks.fill).toHaveBeenCalledWith(expect.anything(), unavailable, TZ, expect.anything());
    expect(result.notice).toBe("No meeting times were added: your calendar couldn't be read. Review before sending.");
    expect(mocks.createHold).not.toHaveBeenCalled();
    const line = String(info.mock.calls[0][0]);
    expect(line).toMatch(/ times=unavailable .* error=401$/);
    expect(line).not.toContain("secret");

    info.mockClear();
    mocks.listHolds.mockRejectedValue(new Error("connect ECONNREFUSED"));
    const unlisted = await writeReplyDraft(draftInput());
    expect(unlisted.notice).toBe("No meeting times were added: your calendar couldn't be read. Review before sending.");
    expect(String(info.mock.calls[0][0])).toMatch(/ error=unknown$/);
  });

  it("a stopped request isn't mistaken for a calendar that can't be read", async () => {
    mocks.listHolds.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("This operation was aborted", "AbortError");
    });

    await expect(writeReplyDraft(draftInput())).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.write).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it("a plan with nothing to offer gives a draft without times and the plan's reason", async () => {
    mocks.plan.mockResolvedValue(timesPlan({ options: [], bookingLink: "", notice: NO_LINK_NOTICE }));
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput());

    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ times: { kind: "unavailable", reason: NO_LINK_NOTICE } }));
    expect(result.notice).toBe(NO_LINK_NOTICE);
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("their busy time with nothing else to offer gives a draft without times and the plan's reason", async () => {
    mocks.read.mockResolvedValue({
      reading: reading({ needs: "answer_their_time", proposed: [{ date: "2026-12-16", time: "10:00" }] }),
      usage: readUsage,
    });
    mocks.plan.mockResolvedValue(timesPlan({ options: [], theirTimes: [theirTime("busy")], bookingLink: "", notice: NO_LINK_NOTICE }));
    mocks.fill.mockReturnValue(passed());

    const result = await writeReplyDraft(draftInput());

    const unavailable = { kind: "unavailable", reason: NO_LINK_NOTICE };
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ times: unavailable }));
    expect(mocks.fill).toHaveBeenCalledWith(expect.anything(), unavailable, TZ, expect.anything());
    expect(result.notice).toBe(NO_LINK_NOTICE);
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("holds already offered to them reach the time finder", async () => {
    mocks.listHolds.mockResolvedValue([hold]);

    await writeReplyDraft(draftInput());

    expect(mocks.plan).toHaveBeenCalledWith(expect.objectContaining({ heldForThem: [hold] }));
  });

  it("offers the link alone with the plan's reason and holds nothing", async () => {
    const notice = "Your calendar has fewer than 2 open times in reach, so the draft offers your calendar link instead.";
    const plan = timesPlan({ options: [], linkOnly: true, notice });
    mocks.plan.mockResolvedValue(plan);
    mocks.fill.mockReturnValue(passed({ offer: "Pick any open time on my calendar at https://calendly.com/example/intro." }));

    const result = await writeReplyDraft(draftInput());

    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ times: { kind: "plan", plan } }));
    expect(result.notice).toBe(notice);
    expect(result.offer).toBeUndefined();
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("checks the draft against the conversation, his notes and About you", async () => {
    const notes = "Point her to https://goamaru.com/jobs and keep it short.";

    await writeReplyDraft(draftInput({ notes }));

    expect(mocks.fill).toHaveBeenCalledWith(expect.anything(), { kind: "plan", plan: timesPlan() }, TZ, {
      texts: [conversation().allText, notes, ABOUT_YOU.text],
      urls: ["https://goamaru.com/post-a-job", "https://goamaru.com/jobs"],
    });
  });

  it("reads and writes as of today in his zone, at the chosen thinking level", async () => {
    const asOf = new Date("2026-12-09T15:00:00.000Z");
    const context = replyContext({ tone: "concise" });

    await runReplay({ asOf, effort: "medium" }, () => writeReplyDraft(draftInput({ notes: "Glad to talk.", context })));

    expect(mocks.conversation).toHaveBeenCalledWith(context);
    expect(mocks.read).toHaveBeenCalledWith({
      conversation: conversation(), notes: "Glad to talk.", profiles: [profile], today: "2026-12-09",
      todayLabel: "Wednesday, December 9, 2026", timeZone: TZ, signal: expect.any(AbortSignal),
    });
    expect(mocks.plan).toHaveBeenCalledWith(expect.objectContaining({ now: asOf }));
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({
      conversation: conversation(), notes: "Glad to talk.", reading: reading(), aboutYou: ABOUT_YOU,
      voiceExamples: "Example voice email.", tone: "concise", todayLabel: "Wednesday, December 9, 2026", timeZone: TZ,
      recipientLine: expect.stringContaining("Recipient's first name: Dana."), effort: "medium", signal: expect.any(AbortSignal),
    }));
    // Each pass's signal is his Stop with the draft's deadline (M3).
    const passSignals: AbortSignal[] = [mocks.read.mock.calls[0][0].signal, mocks.write.mock.calls[0][0].signal];
    expect(passSignals.map((passSignal) => passSignal.aborted)).toEqual([false, false]);

    // This draft's own level beats the replay's; without either, the setting decides.
    await runReplay({ asOf, effort: "medium" }, () => writeReplyDraft(draftInput({ effort: "low" })));
    expect(mocks.write).toHaveBeenLastCalledWith(expect.objectContaining({ effort: "low" }));
    mocks.writerSettings.mockResolvedValue({ enabled: true, effort: "medium" });
    await writeReplyDraft(draftInput());
    expect(mocks.write).toHaveBeenLastCalledWith(expect.objectContaining({ effort: "medium" }));
    controller.abort();
    expect(passSignals.map((passSignal) => passSignal.aborted)).toEqual([true, true]);
  });

  it("stopping before the holds creates none", async () => {
    mocks.fill.mockImplementation(() => {
      controller.abort();
      return heldOffer();
    });

    await expect(writeReplyDraft(draftInput())).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("holds a reply to his own follow-up under the To person's address and name", async () => {
    const followUp = message({
      id: "m2", from: "Arturo Natella <arturo@goamaru.com>", to: "Dana Whitfield <dana@example.org>", labels: ["SENT"],
    });
    const context = replyContext({ replyingTo: followUp, thread: [message(), followUp] });

    await writeReplyDraft(draftInput({ context }));

    expect(mocks.conversation).toHaveBeenCalledWith(context);
    expect(mocks.listHolds).toHaveBeenCalledWith({ threadId: "thread-1", email: "dana@example.org" });
    expect(mocks.createHold).toHaveBeenCalledWith(
      expect.objectContaining({ prospect_email: "dana@example.org", prospect_name: "Dana Whitfield" }),
      controller.signal,
    );

    mocks.conversation.mockReturnValue(conversation({ name: "", email: "dana@example.org" }));
    await writeReplyDraft(draftInput({ context }));
    expect(mocks.createHold).toHaveBeenLastCalledWith(
      expect.objectContaining({ prospect_email: "dana@example.org", prospect_name: "dana" }),
      controller.signal,
    );
  });

  it("in a replay, reports the tokens, timings, times used and what the reply needed", async () => {
    const report: ReplayReport = {};

    const result = await runReplay({ asOf: new Date("2026-12-09T15:00:00.000Z"), report }, () => writeReplyDraft(draftInput()));

    expect(result.usage).toEqual({ inputTokens: 3000, outputTokens: 400 });
    expect(report).toEqual({ usage: result.usage, timings: result.timings, usedSlots: USED, needs: "offer_times" });
    expect(Object.keys(result.timings)).toEqual(["readMs", "findMs", "writeMs", "totalMs"]);
    expect(Object.values(result.timings).every((ms) => Number.isInteger(ms) && ms >= 0)).toBe(true);

    // A hold that fails still reports what the draft spent, with no times held.
    mocks.createHold.mockRejectedValue(googleError());
    const unheld: ReplayReport = {};
    const kept = await runReplay({ asOf: new Date("2026-12-09T15:00:00.000Z"), report: unheld }, () => writeReplyDraft(draftInput()));
    expect(kept.notice).toBe(HOLD_FAILED);
    expect(unheld).toEqual({ usage: kept.usage, timings: kept.timings, usedSlots: [], needs: "offer_times" });
  });

  it("a draft that fails its checks still reports what it spent in a replay", async () => {
    mocks.fill.mockReturnValue(failed('"3pm" isn\'t one of the times given. Offer times only by marker.'));
    const report: ReplayReport = {};

    const drafting = runReplay({ asOf: new Date("2026-12-09T15:00:00.000Z"), report }, () => writeReplyDraft(draftInput()));

    await expect(drafting).rejects.toBeInstanceOf(DraftCheckError);
    // The read, then three writes.
    expect(report.usage).toEqual({ inputTokens: 7000, outputTokens: 1000 });
    expect(report.needs).toBe("offer_times");
    expect(report.usedSlots).toEqual([]);
    expect(Object.keys(report.timings ?? {})).toEqual(["readMs", "findMs", "writeMs", "totalMs"]);
    expect(Object.values(report.timings ?? {}).every((ms) => Number.isInteger(ms) && ms >= 0)).toBe(true);
  });

  it("logs decisions and timings, never email text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await writeReplyDraft(draftInput({ notes: "Thank her for the deck she sent." }));

    expect(info).toHaveBeenCalledTimes(1);
    const [line, ...rest] = info.mock.calls[0];
    expect(rest).toEqual([]);
    expect(line).toMatch(
      /^\[draft-writer\] needs=offer_times times=plan options=3 attempts=1 held=2 readMs=\d+ findMs=\d+ writeMs=\d+ totalMs=\d+ tokens=3000\/400$/,
    );
    for (const word of ["Dana", "summit", "deck", "Intro", "Amaru", "calendly", "Wednesday"]) {
      expect(line).not.toContain(word);
    }
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe("writeReplyDraft — an introduction holds for the person introduced (I5)", () => {
  const INTRO = "Arturo, meet Priya Raman, who runs hiring at a robotics startup. You two should find time to talk.";
  const LEO = { name: "Leo Fischer", email: "leo@example.org" };
  const introMessage = message({
    from: "Leo Fischer <leo@example.org>", to: "Arturo Natella <arturo@example.org>", cc: "Priya Raman <priya@example.org>",
    subject: "Intro: Priya / Arturo", snippet: INTRO, body: INTRO,
  });
  // The introducer writes, so the reply goes to him; the person introduced is in Cc.
  const introduction = (): Conversation => ({
    subject: "Intro: Priya / Arturo",
    threadId: "thread-1",
    messages: [{
      id: "m1", from: introMessage.from, to: introMessage.to, cc: introMessage.cc ?? "",
      date: introMessage.date, mine: false, answering: true, text: INTRO,
    }],
    recipient: LEO,
    allText: `Intro: Priya / Arturo\n\n${INTRO}`,
  });
  const introInput = () => draftInput({ context: replyContext({ replyingTo: introMessage, thread: [introMessage] }) });

  beforeEach(() => {
    mocks.conversation.mockReturnValue(introduction());
  });

  it("holds for the person introduced in Cc, while the reply still answers the introducer", async () => {
    mocks.read.mockResolvedValue({
      reading: reading({ meetingWith: { name: "Priya", email: "priya@example.org" } }), usage: readUsage,
    });

    const result = await writeReplyDraft(introInput());

    expect(mocks.listHolds).toHaveBeenCalledWith({ threadId: "thread-1", email: "priya@example.org" });
    const holdInput = expect.objectContaining({ prospect_name: "Priya Raman", prospect_email: "priya@example.org", proposed_times: USED });
    expect(mocks.checkAvailability).toHaveBeenCalledWith(holdInput);
    expect(mocks.createHold).toHaveBeenCalledWith(holdInput, controller.signal);
    // The reply's recipients don't change: the writer still answers Leo.
    expect(mocks.write.mock.calls[0][0].conversation.recipient).toEqual(LEO);
    expect(result.offer?.hold).toBe(hold);
  });

  it("holds for the reply's recipient when the person named isn't on the thread", async () => {
    mocks.read.mockResolvedValue({
      reading: reading({ meetingWith: { name: "Sam Ortiz", email: "sam@example.org" } }), usage: readUsage,
    });

    await writeReplyDraft(introInput());

    expect(mocks.listHolds).toHaveBeenCalledWith({ threadId: "thread-1", email: "leo@example.org" });
    expect(mocks.createHold).toHaveBeenCalledWith(
      expect.objectContaining({ prospect_name: "Leo Fischer", prospect_email: "leo@example.org" }), controller.signal,
    );
  });

  it("never holds for Arturo himself, and holds for the recipient when no one is named", async () => {
    for (const meetingWith of [{ name: "Arturo Natella", email: "arturo@example.org" }, null]) {
      mocks.createHold.mockClear();
      mocks.read.mockResolvedValue({ reading: reading({ meetingWith }), usage: readUsage });

      await writeReplyDraft(introInput());

      expect(mocks.createHold).toHaveBeenCalledWith(
        expect.objectContaining({ prospect_name: "Leo Fischer", prospect_email: "leo@example.org" }), controller.signal,
      );
    }
  });
});

describe("writeReplyDraft — one deadline per draft (M3, ledger 191)", () => {
  const TOOK_TOO_LONG = "The draft took too long. Try Write with AI again.";
  let T0: number;
  /** Time passing while a mocked step runs. */
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const failure = async (work: Promise<unknown>): Promise<Error> => {
    const error = await work.then(() => null, (thrown: unknown) => thrown);
    if (!(error instanceof Error)) throw new Error("The draft should have failed");
    return error;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T15:00:00.000Z"));
    T0 = Date.now();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts no model call with under 30 s left: the draft took too long, and nothing is held", async () => {
    mocks.read.mockImplementation(async () => { pass(215_000); return { reading: reading(), usage: readUsage }; });
    mocks.write.mockImplementation(async () => { pass(30_000); return { reply: MARKED, usage: writeUsage }; });
    mocks.fill.mockReturnValue(failed("A time nobody gave."));

    const error = await failure(writeReplyDraft(draftInput({ startedAt: T0 })));

    expect(error).toBeInstanceOf(DraftTimeoutError);
    expect(error.message).toBe(TOOK_TOO_LONG);
    // 25 s were left for the second write, so it never started.
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("gives each model call the time left minus 20 s, kept for holds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    mocks.read.mockImplementation(async () => { pass(100_000); return { reading: reading(), usage: readUsage }; });

    await writeReplyDraft(draftInput({ startedAt: T0 }));

    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([250_000, 150_000]);
    // Each call's signal still carries his Stop.
    const readSignal: AbortSignal = mocks.read.mock.calls[0][0].signal;
    const writeSignal: AbortSignal = mocks.write.mock.calls[0][0].signal;
    controller.abort();
    expect(readSignal.aborted).toBe(true);
    expect(writeSignal.aborted).toBe(true);
  });

  it("counts from when the request started", async () => {
    const error = await failure(writeReplyDraft(draftInput({ startedAt: T0 - 245_000 })));

    expect(error.message).toBe(TOOK_TOO_LONG);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("doesn't start making holds with under 20 s left", async () => {
    mocks.read.mockImplementation(async () => { pass(100_000); return { reading: reading(), usage: readUsage }; });
    mocks.write.mockImplementation(async () => { pass(155_000); return { reply: MARKED, usage: writeUsage }; });

    const error = await failure(writeReplyDraft(draftInput({ startedAt: T0 })));

    expect(error.message).toBe(TOOK_TOO_LONG);
    expect(mocks.checkAvailability).not.toHaveBeenCalled();
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("in a replay, counts from the comparison case's start and reports what the draft spent", async () => {
    mocks.read.mockImplementation(async () => { pass(5_000); return { reading: reading(), usage: readUsage }; });
    const report: ReplayReport = {};

    const error = await failure(runReplay(
      { asOf: new Date("2026-12-09T15:00:00.000Z"), startedAt: T0 - 236_000, report },
      () => writeReplyDraft(draftInput()),
    ));

    expect(error.message).toBe(TOOK_TOO_LONG);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.write).not.toHaveBeenCalled();
    expect(report.usage).toEqual({ inputTokens: 1000, outputTokens: 100 });
    expect(report.usedSlots).toEqual([]);
  });

  it("logs one line with the step it stopped at and the time, and nothing from the email", async () => {
    const printed = captureConsole();
    mocks.read.mockImplementation(async () => { pass(250_000); return { reading: reading(), usage: readUsage }; });

    await failure(writeReplyDraft(draftInput({ startedAt: T0 })));

    const out = printed();
    expect(out).toContain("[draft-writer] out of time step=write attempts=0 totalMs=250000 tokens=1000/100");
    expect(out).not.toContain("summit");
  });

  it("says the draft took too long, never KITT, when a model call times out on its own (ledger 191)", async () => {
    const timedOut = () => new OpenAIRequestError("KITT's request was cancelled or timed out.", "timeout");
    mocks.read.mockRejectedValueOnce(timedOut());
    const fromRead = await failure(writeReplyDraft(draftInput()));
    expect(fromRead.message).toBe(TOOK_TOO_LONG);
    expect(fromRead.message).not.toContain("KITT");

    mocks.write.mockRejectedValueOnce(timedOut());
    const fromWrite = await failure(writeReplyDraft(draftInput()));
    expect(fromWrite.message).toBe(TOOK_TOO_LONG);
    expect(mocks.createHold).not.toHaveBeenCalled();
  });

  it("leaves other failures and his Stop as they are", async () => {
    const limited = new OpenAIRequestError("OpenAI request failed (429). OpenAI's rate or usage limit was reached.", "http", 429);
    mocks.read.mockRejectedValueOnce(limited);
    expect(await failure(writeReplyDraft(draftInput()))).toBe(limited);

    const stopped = new OpenAIRequestError("KITT's request was cancelled or timed out.", "timeout");
    mocks.read.mockImplementationOnce(async () => { controller.abort(); throw stopped; });
    expect(await failure(writeReplyDraft(draftInput()))).toBe(stopped);
  });
});
