import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplayOptions, ReplayReport } from "@/lib/draft-replay";
import type { FullMessage } from "@/lib/google-gmail";
import type { MeetingTypeProfile } from "@/lib/meeting-types";
import type { Hold } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  draftPost: vi.fn(),
  getThread: vi.fn(),
  getMeetingTypeProfiles: vi.fn(),
  getSetting: vi.fn(),
  loadAboutYou: vi.fn(),
  query: vi.fn(),
  createEvent: vi.fn(async () => {
    throw new Error("No real hold is ever made here");
  }),
  requireActingUserId: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
// How each writer drafts is the draft route's own tests; here it records what it was asked, and answers as told.
vi.mock("@/app/api/draft/route", () => ({ POST: mocks.draftPost }));
vi.mock("@/lib/google-gmail", () => ({
  getThread: mocks.getThread,
  isGoogleApiNotFound: (error: unknown) => (error as { status?: unknown } | null)?.status === 404,
}));
vi.mock("@/lib/meeting-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/meeting-types")>()),
  getMeetingTypeProfiles: mocks.getMeetingTypeProfiles,
}));
vi.mock("@/lib/settings", () => ({ getSetting: mocks.getSetting, setSetting: vi.fn() }));
vi.mock("@/lib/draft-writer/writer-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/draft-writer/writer-settings")>()),
  loadAboutYou: mocks.loadAboutYou,
}));
vi.mock("@/lib/db", () => ({ query: mocks.query, pool: {} }));
vi.mock("@/lib/google-calendar", () => ({ createEvent: mocks.createEvent, deleteEvent: vi.fn(), listEvents: vi.fn() }));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId: mocks.requireActingUserId, runAsUser: vi.fn() }));

import { GET, POST } from "@/app/api/draft-compare/route";
import { draftNoticeHeaders } from "@/lib/ai-draft-http";
import { isMotionOwner, motionOwnerEmail } from "@/lib/auth-guard";
import { lunaCost } from "@/lib/crm/store/usage";
import { replayContext } from "@/lib/draft-replay";
import {
  BANNED_PHRASES,
  CHECKS,
  pickReplayPoint,
  runCompareCase,
  voiceProblems,
  type CompareCase,
  type CompareCheck,
  type CompareDraft,
} from "@/lib/draft-writer/compare";
import { formatSlotLabel } from "@/lib/draft-writer/find-times";
import { SAMPLE_CASES } from "@/lib/draft-writer/sample-cases";
import { ARTURO_VOICE_RULES } from "@/lib/draft-writer/voice";
import { buildHoldEmailOffer } from "@/lib/hold-email";
import { createCalendarHold, listHoldsForReply } from "@/lib/hold-manager";

const TZ = "America/New_York";
const DEFAULT_LINK = "https://cal.example.org/arturo";
const INTRO_LINK = "https://cal.example.org/arturo/intro";
const LUNCH_LINK = "https://cal.example.org/arturo/lunch";
const ABOUT_LINK = "https://amaru.example.org/programs";
const ABOUT_TEXT = "Arturo runs Amaru, a career-prep firm in Boston. He teaches on Thursdays.";
const CHECK_FAILED = "The AI's draft didn't pass Motion's checks. Your text is unchanged; try again.";
const HELD_NOTICE = "Wednesday, Dec 16 at 10:00 AM EST is already held for them. Confirm it from Holds to send the invite.";

const PROFILES: MeetingTypeProfile[] = [
  { id: "intro-call", name: "Intro call", durationMinutes: 30, meetingMode: "zoom", bookingLink: INTRO_LINK, keywords: ["intro"], isDefault: true, enabled: true },
  { id: "in-person", name: "In person", durationMinutes: 60, meetingMode: "in_person", bookingLink: LUNCH_LINK, keywords: ["lunch"], isDefault: false, enabled: true },
];

const DANA = "Dana Whitfield <dana@example.org>";
const ME = "Arturo Natella <arturo@goamaru.com>";
function message(id: string, from: string, date: string, body: string, extra: Partial<FullMessage> = {}): FullMessage {
  return {
    id, threadId: "thread-1", from, to: from === ME ? DANA : ME, subject: "Intro call?", snippet: body.slice(0, 60),
    date, isRead: true, labels: from === ME ? ["SENT"] : ["INBOX"], body, attachments: [], ...extra,
  };
}
// Them, his reply, them again, and an unsent draft of his.
const A = message("a", DANA, "Tue, 8 Dec 2026 10:00:00 -0500", "Hi Arturo,\n\nCould we find time for a call next week?\n\nDana");
const B = message(
  "b", ME, "Tue, 8 Dec 2026 11:30:00 -0500",
  "Hi Dana,\n\nHappy to. How about Thursday?\n\nArturo\n\nOn Tue, Dec 8, 2026 at 10:00 AM Dana Whitfield <dana@example.org> wrote:\n> Hi Arturo,\n> Could we find time for a call next week?"
);
const C = message("c", DANA, "Wed, 9 Dec 2026 09:15:00 -0500", "Thursday is great. Talk then!");
const DRAFT = message("d", ME, "Wed, 9 Dec 2026 10:00:00 -0500", "Hi Dana, see you Thursday.", { draftId: "r-1", labels: ["DRAFT"] });
const THREAD: CompareCase = { kind: "thread", threadId: "thread-1" };

const OLD_PLAIN = "Hi Dana,\n\nGreat to hear from you. I'll send a few times shortly.\n\nArturo";
const NEW_PLAIN = "Hi Dana,\n\nGood to hear from you. Next week works on my end.\n\nArturo";

/** A 30-minute time on a December day, Eastern. */
function slot(day: string, time: string) {
  const start = new Date(`${day}T${time}:00-05:00`);
  return { start: start.toISOString(), end: new Date(start.getTime() + 30 * 60_000).toISOString() };
}
const MON = slot("2026-12-14", "14:00");
const TUE = slot("2026-12-15", "11:00");
const TUE_AT_2 = slot("2026-12-15", "14:00");
const WED = slot("2026-12-16", "10:00");
const THU = slot("2026-12-17", "11:00");
const label = (time: { start: string }) => formatSlotLabel(time.start, TZ);
/** A hold Motion made for Dana before her email, as his holds table has it. */
const danasHold = (times: Array<{ start: string; end: string }>): Hold => ({
  id: "hold-dana",
  user_id: "user-1",
  prospect_name: "Dana Whitfield",
  prospect_email: "dana@example.org",
  proposed_times: times,
  status: "pending",
  confirmed_time: null,
  google_event_ids: [],
  outreach_channel: "email",
  message_draft: null,
  expires_at: times.at(-1)?.end ?? null,
  created_at: "2026-12-07T15:00:00.000Z",
  updated_at: "2026-12-07T15:00:00.000Z",
  source_thread_id: "thread-1",
});
/** The new writer's offer, its times written as Motion fills them. */
const offerDraft = (times: Array<{ start: string }>) =>
  `Hi Dana,\n\nHappy to talk. Would ${times.map(label).join(" or ")} work for a call? If none of them fit, pick any open time on my calendar at ${INTRO_LINK}\n\nArturo`;

interface Seen {
  replay: ReplayOptions;
  body: { message: string; context: Record<string, unknown> };
  signal: AbortSignal;
}
let seen: Seen[] = [];
/** His holds table, as the database answers a read of it. */
let holdRows: Hold[] = [];
type Fake = (replay: ReplayOptions, req: Request) => Response | Promise<Response>;

/** The draft route, as each writer answers it. */
function writers(fakes: { old: Fake; new: Fake }) {
  mocks.draftPost.mockImplementation(async (req: Request) => {
    const replay = replayContext();
    if (!replay?.writer) throw new Error("The draft route must run in a replay that names its writer");
    seen.push({ replay, body: await req.json(), signal: req.signal });
    return fakes[replay.writer](replay, req);
  });
}
const report = (replay: ReplayOptions, fields: ReplayReport) => Object.assign(replay.report ?? {}, fields);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const plain = (draft: string, headers: Record<string, string> = {}) =>
  new Response(draft, { headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } });
const failed = (error: string, status = 500) => Response.json({ error }, { status });

/** Today's plain reply, streamed a chunk at a time. */
function streamed(chunks: string[], delayMs: number): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const [index, chunk] of chunks.entries()) {
        if (index > 0) await sleep(delayMs);
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** A held draft as the route answers it, its hold made inside the replay. */
async function held(draft: string, times: Array<{ start: string; end: string }>): Promise<Response> {
  const hold = await createCalendarHold({
    prospect_name: "Dana Whitfield", prospect_email: "dana@example.org", proposed_times: times, outreach_channel: "email", message_draft: draft,
  });
  return Response.json({
    draft,
    hold: { id: hold.id, status: hold.status, proposedTimes: hold.proposed_times, expiresAt: hold.expires_at },
    meetingType: { id: "intro-call", name: "Intro call", durationMinutes: 30, meetingMode: "zoom", bookingLink: INTRO_LINK },
  });
}

function compareRequest(body: unknown, signal?: AbortSignal): Request {
  return new Request("https://motion.test/api/draft-compare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal,
  });
}

function check(draft: CompareDraft, name: string): CompareCheck | undefined {
  return draft.checks.find((candidate) => candidate.name === name);
}

beforeEach(() => {
  seen = [];
  holdRows = [];
  mocks.requireActingUserId.mockResolvedValue("user-1");
  // His holds may be read; nothing else is ever read or written.
  mocks.query.mockImplementation(async (sql: string) => {
    if (/^SELECT \* FROM holds\b/.test(sql.trim())) return holdRows;
    throw new Error("Only his holds are ever read here");
  });
  mocks.auth.mockResolvedValue({ user: { id: "user-1", email: "arturo@goamaru.com" } });
  mocks.getThread.mockResolvedValue([A, B, C, DRAFT]);
  mocks.getMeetingTypeProfiles.mockResolvedValue(PROFILES);
  mocks.getSetting.mockImplementation(async (key: string, fallback = "") =>
    key === "default_booking_link" ? ` ${DEFAULT_LINK} ` : fallback
  );
  mocks.loadAboutYou.mockResolvedValue({ text: ABOUT_TEXT, links: [{ label: "Programs", url: ABOUT_LINK }] });
  writers({ old: () => plain(OLD_PLAIN), new: () => plain(NEW_PLAIN) });
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("who may use the comparison", () => {
  it("only the owner may use it", async () => {
    const run = () => compareRequest({ case: { kind: "sample", id: "no-meeting" }, effort: "low" });

    mocks.auth.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect((await POST(run())).status).toBe(401);

    mocks.auth.mockResolvedValue({ user: { id: "user-2", email: "dana@goamaru.com" } });
    for (const response of [await GET(), await POST(run())]) {
      expect(response.status).toBe(403);
      // No address in the answer, his or theirs.
      expect(JSON.stringify(await response.json())).not.toContain("@");
    }
    expect(mocks.draftPost).not.toHaveBeenCalled();

    mocks.auth.mockResolvedValue({ user: { id: "user-1", email: " Arturo@GoAmaru.com " } });
    const listed = await GET();
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ samples: SAMPLE_CASES.map(({ id, title, row }) => ({ id, title, row })) });
    const compared = await POST(run());
    expect(compared.status).toBe(200);
    expect(await compared.json()).toMatchObject({ id: "no-meeting", old: { draft: OLD_PLAIN }, new: { draft: NEW_PLAIN } });
  });

  it("knows the owner by MOTION_OWNER_EMAIL when it is set, else by Arturo's address", () => {
    expect(motionOwnerEmail()).toBe("arturo@goamaru.com");
    expect(isMotionOwner("ARTURO@goamaru.com ")).toBe(true);
    expect(isMotionOwner("dana@goamaru.com")).toBe(false);
    expect(isMotionOwner("")).toBe(false);
    expect(isMotionOwner(null)).toBe(false);
    expect(isMotionOwner(undefined)).toBe(false);

    vi.stubEnv("MOTION_OWNER_EMAIL", " Owner@Example.org ");
    expect(motionOwnerEmail()).toBe("owner@example.org");
    expect(isMotionOwner("owner@example.org")).toBe(true);
    expect(isMotionOwner("arturo@goamaru.com")).toBe(false);
  });

  it("lets the dev bypass through, as requireAuth does", async () => {
    vi.stubEnv("DEV_BYPASS_AUTH", "true");
    vi.resetModules();
    const { requireOwner } = await import("@/lib/auth-guard");
    expect(await requireOwner()).toBeNull();
    expect(mocks.auth).not.toHaveBeenCalled();
  });
});

describe("replaying a thread", () => {
  it("replays a thread as of the email it answers, with both writers and holds off", async () => {
    writers({
      old: () => plain(OLD_PLAIN),
      new: async (replay) => {
        report(replay, { usedSlots: [TUE, WED] });
        return held(offerDraft([TUE, WED]), [TUE, WED]);
      },
    });
    const result = await runCompareCase(THREAD, "medium");

    expect(mocks.getThread).toHaveBeenCalledWith("thread-1");
    expect(seen.map((call) => call.replay.writer).sort()).toEqual(["new", "old"]);
    for (const call of seen) {
      expect(call.replay.asOf.toISOString()).toBe("2026-12-08T15:00:00.000Z");
      expect(call.replay.effort).toBe("medium");
      // A real thread reads his real calendar and holds, as of then.
      expect(call.replay.calendar).toBeUndefined();
      expect(call.replay.holds).toBeUndefined();
      expect(call.replay.report).toBeDefined();
      expect(call.body).toEqual({
        message: "",
        context: {
          mode: "reply",
          instructionMode: "thread",
          tone: "warm-executive",
          schedulingMode: "offer",
          recipientHeader: DANA,
          replyingTo: A,
          thread: [A],
        },
      });
    }
    // The hold was a dry run: nothing reached his calendar. The database was
    // read once, for the holds made for her by then, by thread or address.
    expect(mocks.createEvent).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.query.mock.calls[0][1]).toEqual(["user-1", "thread-1", "dana@example.org", "2026-12-08T15:00:00.000Z"]);
    expect(result).toMatchObject({
      id: "thread-1",
      title: "Intro call?",
      asOf: "2026-12-08T15:00:00.000Z",
      replyingTo: { from: DANA, subject: "Intro call?", date: A.date },
      sent: "Hi Dana,\n\nHappy to. How about Thursday?\n\nArturo",
      old: { draft: OLD_PLAIN, heldTimes: [] },
      new: { draft: offerDraft([TUE, WED]), heldTimes: [label(TUE), label(WED)] },
    });
    expect(result.old.error).toBeUndefined();
    expect(result.new.error).toBeUndefined();
  });

  it("answers the last email he replied to and shows what he sent", () => {
    expect(pickReplayPoint([A, B, C, DRAFT])).toEqual({ replyingTo: A, upTo: [A], sent: B });
    expect(pickReplayPoint([A, B, C, DRAFT], "c")).toEqual({ replyingTo: C, upTo: [A, B, C] });

    // He answered the newest of theirs: that one.
    const D = message("e", ME, "Wed, 9 Dec 2026 11:00:00 -0500", "Talk Thursday!");
    expect(pickReplayPoint([A, B, C, D])).toEqual({ replyingTo: C, upTo: [A, B, C], sent: D });
    // He answered none: their newest.
    expect(pickReplayPoint([A])).toEqual({ replyingTo: A, upTo: [A] });
    // Nothing of theirs, an email not in the thread, or a draft: nothing to answer.
    expect(pickReplayPoint([B, DRAFT])).toBeNull();
    expect(pickReplayPoint([A, B, C], "missing")).toBeNull();
    expect(pickReplayPoint([A, B, C, DRAFT], "d")).toBeNull();
  });

  it("answers the email he picks, with his notes, to the people his reply would go to", async () => {
    const own = message("f", ME, "Wed, 9 Dec 2026 12:00:00 -0500", "Hi Dana,\n\nFollowing up on Thursday.\n\nArturo");
    mocks.getThread.mockResolvedValue([A, B, C, own]);
    await runCompareCase({ kind: "thread", threadId: "thread-1", messageId: "f", notes: " Ask about her budget " }, "low");

    for (const call of seen) {
      expect(call.replay.asOf.toISOString()).toBe("2026-12-09T17:00:00.000Z");
      expect(call.body.message).toBe("Ask about her budget");
      // His own email answers the people it went to.
      expect(call.body.context).toMatchObject({ instructionMode: "notes", recipientHeader: DANA, replyingTo: own, thread: [A, B, C, own] });
    }
  });

  it("starts both writers' time when the case starts, so the time before them counts (M3)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-10T15:00:00.000Z"));
      const caseStart = Date.now();
      // Reading the thread takes 4 s before either writer starts.
      mocks.getThread.mockImplementationOnce(async () => {
        vi.setSystemTime(caseStart + 4_000);
        return [A, B, C, DRAFT];
      });
      writers({ old: () => plain("Today's reply"), new: () => plain("The new reply") });

      await runCompareCase(THREAD, "low");

      expect(seen.map((call) => [call.replay.writer, call.replay.startedAt]).sort()).toEqual([["new", caseStart], ["old", caseStart]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands both writers the comparison's signal, so Stop ends both", async () => {
    const controller = new AbortController();
    const stopped: Record<string, boolean> = {};
    writers({
      old: async (_replay, req) => {
        await sleep(5);
        stopped.old = req.signal.aborted;
        return new Response(null, { status: 499 });
      },
      new: (_replay, req) => {
        controller.abort();
        stopped.new = req.signal.aborted;
        return new Response(null, { status: 499 });
      },
    });
    await expect(runCompareCase(THREAD, "low", controller.signal)).rejects.toThrow();
    await vi.waitFor(() => expect(stopped).toEqual({ old: true, new: true }));
  });
});

describe("his voice", () => {
  it("flags apologies, colons, banned phrases and stacked thanks, but not clock times or links", () => {
    expect(voiceProblems("Sorry for the delay. Here are three options: …")).toEqual(["Apology", "Colon"]);
    expect(voiceProblems("Does 10:00 AM work? https://example.org/x")).toEqual([]);

    expect(voiceProblems("I apologize. My apologies, I apologise. So sorry.")).toEqual(["Apology"]);
    expect(voiceProblems("Thank you in advance for the deck.")).toEqual(["Thanks in advance"]);
    expect(voiceProblems("Thanks in advance!")).toEqual(["Thanks in advance"]);
    expect(voiceProblems("Thanks for your patience while I caught up.")).toEqual(["Late-reply line"]);
    expect(voiceProblems("Thank you for your patience.")).toEqual(["Late-reply line"]);
    expect(voiceProblems("Just checking in. Whenever works best for you is fine.")).toEqual([
      "Banned phrase: just checking in",
      "Banned phrase: whenever works best for you",
    ]);
    expect(voiceProblems("Thanks for the deck. Thank you again for lunch!")).toEqual(["More than one thanks"]);
    // Each problem once, in order.
    expect(
      voiceProblems("Sorry to bother you: thanks, and thanks in advance. Thanks for your patience, if you have a chance, given our mutual interest. Note: sorry.")
    ).toEqual([
      "Apology",
      "Thanks in advance",
      "Late-reply line",
      "Banned phrase: sorry to bother",
      "Banned phrase: if you have a chance",
      "Banned phrase: mutual interest",
      "Colon",
      "More than one thanks",
    ]);
    // Clock times, links and addresses keep their colons.
    expect(voiceProblems("See you at 9:30, 10:00AM or 14:45. It's at http://example.org, or mailto:dana@example.org.")).toEqual([]);
    expect(voiceProblems("Thankful for the note. Thanks!")).toEqual([]);
  });

  it("bans the phrases his voice rules ban", () => {
    expect(BANNED_PHRASES).toHaveLength(5);
    for (const phrase of BANNED_PHRASES) expect(ARTURO_VOICE_RULES).toContain(`"${phrase}"`);
  });

  it("checks every draft's voice", async () => {
    writers({ old: () => plain("Hi Dana,\n\nSorry for the delay. Here are three options: soon."), new: () => plain(NEW_PLAIN) });
    const result = await runCompareCase(THREAD, "low");
    expect(check(result.old, CHECKS.voice)).toEqual({ name: CHECKS.voice, ok: false, detail: "Apology, Colon" });
    expect(check(result.new, CHECKS.voice)).toEqual({ name: CHECKS.voice, ok: true });
  });
});

describe("Times used are the times held", () => {
  it("checks the new writer held exactly the times it used", async () => {
    writers({
      old: () => plain(OLD_PLAIN),
      new: async (replay) => {
        report(replay, { usedSlots: [MON, TUE, THU] });
        return held(offerDraft([MON, TUE]), [MON, TUE, WED]);
      },
    });
    const result = await runCompareCase(THREAD, "low");
    expect(check(result.new, CHECKS.held)).toEqual({
      name: CHECKS.held,
      ok: false,
      detail: `Used but not held: ${label(THU)}. Held but not used: ${label(WED)}. Held but not in the draft: ${label(WED)}.`,
    });
    // Today's writer has no report to check against.
    expect(check(result.old, CHECKS.held)).toBeUndefined();
  });

  it("fails when a held time is missing from the draft", async () => {
    writers({
      old: () => plain(OLD_PLAIN),
      new: async (replay) => {
        report(replay, { usedSlots: [TUE, WED] });
        return held(offerDraft([TUE]), [TUE, WED]);
      },
    });
    const result = await runCompareCase(THREAD, "low");
    expect(check(result.new, CHECKS.held)).toEqual({ name: CHECKS.held, ok: false, detail: `Held but not in the draft: ${label(WED)}.` });
  });

  it("passes when the times used were held, in any order, and all show in the draft", async () => {
    writers({
      old: () => plain(OLD_PLAIN),
      new: async (replay) => {
        report(replay, { usedSlots: [WED, TUE] });
        return held(offerDraft([TUE, WED]), [TUE, WED]);
      },
    });
    const result = await runCompareCase(THREAD, "low");
    expect(check(result.new, CHECKS.held)).toEqual({ name: CHECKS.held, ok: true });
  });

  it("passes with nothing held and nothing used", async () => {
    writers({
      old: () => plain(OLD_PLAIN),
      new: (replay) => {
        report(replay, { usedSlots: [] });
        return plain(NEW_PLAIN);
      },
    });
    const result = await runCompareCase(THREAD, "low");
    expect(check(result.new, CHECKS.held)).toEqual({ name: CHECKS.held, ok: true });
  });
});

describe("No invented times or links", () => {
  it("passes today's held offer, written in its bullets", async () => {
    const offer = buildHoldEmailOffer({
      prospectName: "Dana Whitfield",
      slots: [MON, TUE, WED],
      durationMinutes: 30,
      bookingLink: DEFAULT_LINK,
      senderName: "Arturo",
      timeZone: TZ,
      contextualOpening: true,
    });
    writers({ old: () => held(`Hi Dana,\n\nHappy to find a time.\n\n${offer}\n\nArturo`, [MON, TUE, WED]), new: () => plain(NEW_PLAIN) });
    const result = await runCompareCase(THREAD, "low");
    expect(result.old.heldTimes).toEqual([label(MON), label(TUE), label(WED)]);
    expect(check(result.old, CHECKS.strays)).toEqual({ name: CHECKS.strays, ok: true });
  });

  it("passes the new writer's times as Motion writes them", async () => {
    writers({ old: () => plain(OLD_PLAIN), new: () => held(offerDraft([TUE, WED]), [TUE, WED]) });
    const result = await runCompareCase(THREAD, "low");
    expect(check(result.new, CHECKS.strays)).toEqual({ name: CHECKS.strays, ok: true });
  });

  it("flags a time, a day or a link nobody gave, and a held time only its own draft holds", async () => {
    writers({
      old: () => plain(`Hi Dana,\n\nHow about Friday at 4:30 PM, or ${label(TUE)}? Book at https://calendly.example.com/someone\n\nArturo`),
      new: () => held(offerDraft([TUE, WED]), [TUE, WED]),
    });
    const result = await runCompareCase(THREAD, "low");
    const strays = check(result.old, CHECKS.strays);
    expect(strays?.ok).toBe(false);
    for (const typed of ['"Friday"', '"4:30 PM"', '"Tuesday"', '"Dec 15"', '"11:00 AM"', "calendly.example.com/someone"]) {
      expect(strays?.detail).toContain(typed);
    }
    // In plain words: Arturo reads these, so they never send him to markers.
    expect(strays?.detail).toContain(`"Friday" isn't a day the conversation or his notes mention. Leave it out.`);
    expect(strays?.detail).toContain(`"4:30 PM" isn't a time the conversation or his notes mention. Leave it out.`);
    expect(strays?.detail).toContain(
      `The link "https://calendly.example.com/someone" isn't one Arturo shares. Use only a link from About you or his notes.`
    );
    expect(strays?.detail).not.toMatch(/marker|\{\{LINK\}\}/);
    expect(check(result.new, CHECKS.strays)?.ok).toBe(true);
  });

  it("passes today's held times as its prompt lists them, with zones and without", async () => {
    const draft =
      "Hi Dana,\n\nHappy to find a time. I'm free Monday, December 14 from 2:00 PM EST to 2:30 PM EST, " +
      "Tuesday, December 15 from 11:00 AM to 11:30 AM or Wednesday, December 16 from 10:00 AM EST to 10:30 AM EST. " +
      "Would one of those work?\n\nArturo";
    writers({ old: () => held(draft, [MON, TUE, WED]), new: () => plain(NEW_PLAIN) });
    const result = await runCompareCase(THREAD, "low");
    expect(check(result.old, CHECKS.strays)).toEqual({ name: CHECKS.strays, ok: true });
  });

  // The review's three: the pieces of held times, put together into times nobody held.
  it.each([
    {
      made: "days and times swapped between held times",
      times: [MON, TUE, WED],
      prose: "Monday, Dec 14 at 11:00 AM or Tuesday, Dec 15 at 10:00 AM",
      flagged: ['"Monday"', '"Dec 14"', '"11:00 AM"', '"Tuesday"', '"Dec 15"', '"10:00 AM"'],
    },
    {
      made: "a weekday, date and time from three different held times",
      times: [MON, TUE, WED],
      prose: "Monday, Dec 16 at 2:00 PM",
      flagged: ['"Monday"', '"Dec 16"', '"2:00 PM"'],
    },
    {
      made: "a held time's end as a start",
      times: [MON],
      prose: "Monday, Dec 14 at 2:30 PM",
      flagged: ['"Monday"', '"Dec 14"', '"2:30 PM"'],
    },
  ])("flags $made", async ({ times, prose, flagged }) => {
    writers({ old: () => held(`Hi Dana,\n\nWould ${prose} work for a call?\n\nArturo`, times), new: () => plain(NEW_PLAIN) });
    const result = await runCompareCase(THREAD, "low");
    const strays = check(result.old, CHECKS.strays);
    expect(strays?.ok).toBe(false);
    for (const typed of flagged) expect(strays?.detail).toContain(typed);
  });

  it("passes a time already held for them whose offer isn't in the conversation (S20), and only then", async () => {
    const draft = `Hi Dana,\n\n${label(WED)} works. Talk then.\n\nArturo`;
    writers({ old: () => plain(draft), new: () => plain(NEW_PLAIN) });
    let result = await runCompareCase(THREAD, "low");
    expect(check(result.old, CHECKS.strays)?.ok).toBe(false);

    holdRows = [danasHold([MON, TUE, WED])];
    result = await runCompareCase(THREAD, "low");
    expect(check(result.old, CHECKS.strays)).toEqual({ name: CHECKS.strays, ok: true });
  });

  it("allows his About you text and links, links in his notes, every meeting type's link and the default link", async () => {
    writers({
      old: () => plain(`Hi Dana,\n\nArturo teaches on Thursdays. See ${ABOUT_LINK}, https://notes.example.org/guide, ${INTRO_LINK}, ${LUNCH_LINK} and ${DEFAULT_LINK}.\n\nArturo`),
      new: () => plain(NEW_PLAIN),
    });
    const result = await runCompareCase({ ...THREAD, notes: "Point her to https://notes.example.org/guide" }, "low");
    expect(check(result.old, CHECKS.strays)).toEqual({ name: CHECKS.strays, ok: true });
  });
});

describe("what each draft costs and how long it takes", () => {
  it("shows the new writer's tokens and cost, even when its draft failed", async () => {
    writers({
      old: () => plain(OLD_PLAIN),
      new: (replay) => {
        report(replay, { usage: { inputTokens: 3000, outputTokens: 400 } });
        return plain(NEW_PLAIN);
      },
    });
    let result = await runCompareCase(THREAD, "low");
    expect(result.new).toMatchObject({ tokens: { input: 3000, output: 400 }, costUsd: lunaCost(3000, 400) });
    expect(result.old.tokens).toBeUndefined();
    expect(result.old.costUsd).toBeUndefined();

    seen = [];
    writers({
      old: () => failed("Draft request failed"),
      new: (replay) => {
        report(replay, { usage: { inputTokens: 5200, outputTokens: 900 } });
        return failed(CHECK_FAILED);
      },
    });
    result = await runCompareCase(THREAD, "low");
    expect(result.new).toEqual({
      draft: "",
      heldTimes: [],
      error: CHECK_FAILED,
      ms: expect.any(Number),
      firstTextMs: result.new.ms,
      tokens: { input: 5200, output: 900 },
      costUsd: lunaCost(5200, 900),
      checks: [],
    });
    expect(result.old).toMatchObject({ draft: "", heldTimes: [], error: "Draft request failed", checks: [] });
  });

  it("times the first text of a streamed draft, and a whole draft at once", async () => {
    writers({
      old: async () => {
        await sleep(30);
        // 120 ms from the first text to the last: room for a busy machine.
        return streamed(["Hi Dana,", "\n\nThursday works.", "\n\nArturo"], 60);
      },
      new: async () => {
        await sleep(30);
        return held(offerDraft([TUE, WED]), [TUE, WED]);
      },
    });
    const result = await runCompareCase(THREAD, "low");
    expect(result.old.draft).toBe("Hi Dana,\n\nThursday works.\n\nArturo");
    expect(result.old.firstTextMs).toBeGreaterThanOrEqual(25);
    expect(result.old.ms - result.old.firstTextMs).toBeGreaterThanOrEqual(60);
    expect(result.new.ms).toBeGreaterThanOrEqual(25);
    expect(result.new.firstTextMs).toBe(result.new.ms);
  });

  it("logs one line with the case and the times, and nothing from the email", async () => {
    const spies = (["info", "log", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    await runCompareCase({ ...THREAD, notes: "Ask about her budget" }, "low");
    const lines = spies.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(" ")));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[draft-compare\] case=thread-1 oldMs=\d+ newMs=\d+$/);
  });
});

describe("Matches the case", () => {
  const offerHeld = () => held(offerDraft([TUE, WED]), [TUE, WED]);
  it.each([
    {
      id: "send-times",
      passes: offerHeld,
      fails: () => plain(NEW_PLAIN),
      detail: "Expected 2 or 3 held times, got none.",
    },
    {
      id: "their-time-free",
      passes: () => held(`Hi Priya,\n\n${label(TUE_AT_2)} works. Talk then.\n\nArturo`, [TUE_AT_2]),
      fails: offerHeld,
      detail: "Expected 1 held time, got 2.",
    },
    {
      id: "picks-held-time",
      passes: () => plain("Hi Sam,\n\nWednesday at 10 it is. Talk then.\n\nArturo", draftNoticeHeaders(HELD_NOTICE)),
      fails: () => plain("Hi Sam,\n\nWednesday at 10 it is. Talk then.\n\nArturo"),
      detail: "Expected a notice pointing to Holds.",
    },
    {
      id: "full-calendar",
      passes: () => plain(`Hi Avery,\n\nThe next few weeks are full. Pick any open time on my calendar at ${INTRO_LINK} and we'll talk.\n\nArturo`),
      fails: () => plain(NEW_PLAIN),
      detail: "Expected the calendar link in the draft.",
    },
    {
      id: "no-meeting",
      passes: () => plain(NEW_PLAIN),
      fails: offerHeld,
      detail: "Expected no hold, got 2 held times.",
    },
    {
      id: "invitation",
      passes: () => plain("Hi Hannah,\n\nThe holiday dinner sounds lovely. [Will he attend?]\n\nArturo"),
      fails: offerHeld,
      detail: "Expected no hold, got 2 held times.",
    },
  ])("checks $id against what it should do", async ({ id, passes, fails, detail }) => {
    writers({ old: fails, new: passes });
    const result = await runCompareCase({ kind: "sample", id }, "low");
    expect(check(result.new, CHECKS.matches)).toEqual({ name: CHECKS.matches, ok: true });
    expect(check(result.old, CHECKS.matches)).toEqual({ name: CHECKS.matches, ok: false, detail });
  });

  it("holds Motion to the right times: a held time where a link alone was due fails", async () => {
    writers({ old: offerHeld, new: () => plain(NEW_PLAIN) });
    const result = await runCompareCase({ kind: "sample", id: "full-calendar" }, "low");
    expect(check(result.old, CHECKS.matches)).toEqual({ name: CHECKS.matches, ok: false, detail: "Expected no hold, got 2 held times." });
  });

  it("replays a made-up case with its own notes, date, calendar and holds", async () => {
    const sample = SAMPLE_CASES.find((candidate) => candidate.id === "picks-held-time")!;
    const replyingTo = sample.thread.find((candidate) => candidate.id === sample.replyingToId)!;
    const result = await runCompareCase({ kind: "sample", id: sample.id }, "low");
    expect(seen).toHaveLength(2);
    for (const call of seen) {
      expect(call.replay.asOf.toISOString()).toBe(sample.asOf);
      expect(call.replay.calendar).toBe(sample.calendar);
      expect(call.replay.holds).toBe(sample.holds);
      expect(call.body).toEqual({
        message: "",
        context: {
          mode: "reply",
          instructionMode: "thread",
          tone: "warm-executive",
          schedulingMode: "offer",
          recipientHeader: replyingTo.from,
          replyingTo,
          thread: sample.thread,
        },
      });
    }
    expect(mocks.getThread).not.toHaveBeenCalled();
    expect(result).toMatchObject({ id: sample.id, title: sample.title, asOf: sample.asOf });
    expect(result.sent).toBeUndefined();

    seen = [];
    await runCompareCase({ kind: "sample", id: "notes-other" }, "low");
    expect(seen.map((call) => [call.body.message, call.body.context.instructionMode])).toEqual([
      ["Thank her for the deck", "notes"],
      ["Thank her for the deck", "notes"],
    ]);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("replays a made-up case without holds with none, so his real holds are never read", async () => {
    const found: Hold[][] = [];
    writers({
      old: () => plain(OLD_PLAIN),
      // As the new writer does, it reads the holds already made for them.
      new: async () => {
        found.push(await listHoldsForReply({ threadId: "sample-send-times", email: "jordan@example.org" }));
        return plain(NEW_PLAIN);
      },
    });
    await runCompareCase({ kind: "sample", id: "send-times" }, "low");
    expect(seen).toHaveLength(2);
    for (const call of seen) expect(call.replay.holds).toEqual([]);
    expect(found).toEqual([[]]);
    expect(mocks.requireActingUserId).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("checks the one time held is the time they named", async () => {
    writers({
      old: () => held(`Hi Priya,\n\n${label(TUE)} works. Talk then.\n\nArturo`, [TUE]),
      new: () => held(`Hi Priya,\n\n${label(TUE_AT_2)} works. Talk then.\n\nArturo`, [TUE_AT_2]),
    });
    const result = await runCompareCase({ kind: "sample", id: "their-time-free" }, "low");
    expect(check(result.new, CHECKS.matches)).toEqual({ name: CHECKS.matches, ok: true });
    expect(check(result.old, CHECKS.matches)).toEqual({
      name: CHECKS.matches,
      ok: false,
      detail: `Expected the held time to be ${label(TUE_AT_2)}, got ${label(TUE)}.`,
    });
  });

  it("checks the notice names the time already held for them", async () => {
    const elsewhere = `${label(MON)} is already held for them. Confirm it from Holds to send the invite.`;
    const draft = "Hi Sam,\n\nWednesday at 10 it is. Talk then.\n\nArturo";
    writers({ old: () => plain(draft, draftNoticeHeaders(elsewhere)), new: () => plain(draft, draftNoticeHeaders(HELD_NOTICE)) });
    const result = await runCompareCase({ kind: "sample", id: "picks-held-time" }, "low");
    expect(check(result.new, CHECKS.matches)).toEqual({ name: CHECKS.matches, ok: true });
    expect(check(result.old, CHECKS.matches)).toEqual({
      name: CHECKS.matches,
      ok: false,
      detail: `Expected the notice to name ${label(WED)}.`,
    });
  });

  it("is checked on made-up cases only", async () => {
    const result = await runCompareCase(THREAD, "low");
    expect(result.old.checks.map((candidate) => candidate.name)).toEqual([CHECKS.strays, CHECKS.voice]);
    expect(result.new.checks.map((candidate) => candidate.name)).toEqual([CHECKS.strays, CHECKS.voice, CHECKS.held]);
  });
});

describe("the route's answers", () => {
  it.each([
    ["text that isn't JSON", "{"],
    ["no case", { effort: "low" }],
    ["an unknown kind of case", { case: { kind: "draft", id: "lunch" }, effort: "low" }],
    ["a made-up case without an id", { case: { kind: "sample", id: " " }, effort: "low" }],
    ["a thread without an id", { case: { kind: "thread", threadId: "" }, effort: "low" }],
    ["notes that aren't text", { case: { kind: "thread", threadId: "thread-1", notes: 3 }, effort: "low" }],
    ["an email id that isn't text", { case: { kind: "thread", threadId: "thread-1", messageId: 7 }, effort: "low" }],
    ["an effort Motion doesn't offer", { case: { kind: "sample", id: "lunch" }, effort: "high" }],
    ["a made-up case that doesn't exist", { case: { kind: "sample", id: "missing" }, effort: "low" }],
  ])("answers 400 to %s", async (_, body) => {
    const response = await POST(compareRequest(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.any(String) });
    expect(mocks.draftPost).not.toHaveBeenCalled();
  });

  it("answers 400 to a thread with no email from them", async () => {
    mocks.getThread.mockResolvedValue([B, DRAFT]);
    const response = await POST(compareRequest({ case: THREAD, effort: "low" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "This thread has no email from them to answer." });
    expect(mocks.draftPost).not.toHaveBeenCalled();
  });

  it("answers 400 when Gmail has no such thread", async () => {
    mocks.getThread.mockRejectedValue(Object.assign(new Error("Requested entity was not found."), { status: 404 }));
    const response = await POST(compareRequest({ case: THREAD, effort: "low" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Gmail has no thread with that id." });
  });

  it("answers 499 when Stop ends the comparison", async () => {
    const controller = new AbortController();
    writers({
      old: () => {
        controller.abort();
        return new Response(null, { status: 499 });
      },
      new: () => new Response(null, { status: 499 }),
    });
    const response = await POST(compareRequest({ case: { kind: "sample", id: "send-times" }, effort: "low" }, controller.signal));
    expect(response.status).toBe(499);
  });

  it("answers 500 in plain words and logs only the error's code", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getThread.mockRejectedValue(Object.assign(new Error("Token for arturo@goamaru.com was revoked"), { code: "invalid_grant" }));
    const response = await POST(compareRequest({ case: THREAD, effort: "low" }));
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: string };
    expect(body.error).not.toMatch(/@|revoked/);
    expect(error.mock.calls).toEqual([["[draft-compare] failed error=invalid_grant"]]);
  });
});
