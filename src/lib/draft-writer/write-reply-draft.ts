import { motionOwnerEmail } from "@/lib/auth-guard";
import { getSchedulingTimeZone } from "@/lib/calendar-busy";
import { buildRecipientLine, normalizeDraftTone, type DraftContext } from "@/lib/draft-prompt";
import { currentTime, replayContext } from "@/lib/draft-replay";
import { buildConversation, meetingPerson, type Conversation } from "@/lib/draft-writer/conversation";
import { fillReply, findStrayTimesAndLinks, linksIn, type FillResult } from "@/lib/draft-writer/fill-and-check";
import { formatSlotLabel, NEEDS_TIMES, planTimes } from "@/lib/draft-writer/find-times";
import { readReply, type ReplyReading } from "@/lib/draft-writer/read-pass";
import type { TheirTimeCheck } from "@/lib/draft-writer/their-times";
import { writeReply, type TimesState, type WriteInput, type WrittenReply } from "@/lib/draft-writer/write-pass";
import { loadAboutYou, loadWriterSettings, type WriterEffort } from "@/lib/draft-writer/writer-settings";
import { checkHoldAvailability, HoldAvailabilityChanged } from "@/lib/hold-availability";
import { createCalendarHold, listHoldsForReply } from "@/lib/hold-manager";
import { errorForLog } from "@/lib/log-error";
import { getMeetingTypeProfiles, type MeetingTypeProfile } from "@/lib/meeting-types";
import { OpenAIRequestError, type OpenAIUsage } from "@/lib/openai-responses";
import { getSetting } from "@/lib/settings";
import { BOOKING_LINK_KEY, DRAFT_VOICE_EXAMPLES_KEY } from "@/lib/settings-helpers";
import { zonedDay } from "@/lib/time-zones";
import type { CreateHoldInput, Hold, MeetingMode, ProposedTime } from "@/lib/types";

/** The AI's draft broke a rule twice (three times with times): nothing is shown. */
export class DraftCheckError extends Error {}

/** The draft ran out of its time, or a model call timed out: nothing was held (M3). */
export class DraftTimeoutError extends Error {
  constructor() {
    super("The draft took too long. Try Write with AI again.");
  }
}

export interface WriterInput {
  notes: string;
  context: DraftContext;
  /** The box can keep calendar holds and has none yet. */
  mayHold: boolean;
  signal: AbortSignal;
  effort?: WriterEffort;
  /** When the request started, in ms; the draft's time counts from it. */
  startedAt?: number;
}

export interface WriterResult {
  draft: string;
  /** Only when holds were made: the reply around the offer paragraph, and what was held. */
  offer?: {
    intro: string;
    text: string;
    outro: string;
    hold: Hold;
    profile: MeetingTypeProfile;
    meetingMode: MeetingMode;
    bookingLink: string;
  };
  notice?: string;
  reading: ReplyReading;
  /** The times Motion held for this draft; empty when it held none (a time already held for them, a failed hold). */
  usedSlots: ProposedTime[];
  timings: { readMs: number; findMs: number; writeMs: number; totalMs: number };
  usage: { inputTokens: number; outputTokens: number };
  attempts: number;
}

const CHECK_FAILED = "The AI's draft didn't pass Motion's checks. Your text is unchanged; try again.";
const NO_HOLDS_HERE = "this box can't keep calendar holds";
const NO_RECIPIENT = "Motion couldn't tell who the meeting is with";
const CALENDAR_UNREADABLE = "your calendar couldn't be read";
const TIMES_FAILED_CHECK = "the AI's times didn't pass Motion's check";
const CALENDAR_CHANGED =
  "No meeting times were added: your calendar changed while the draft was being written. Try Write with AI again.";
const HOLD_FAILED =
  "No meeting times were added: Motion couldn't hold the times on your calendar. Try Write with AI again.";
const MARKER = /\{\{[^{}]*\}\}/g;
// One deadline per draft, inside the function's 300 s (M3). A model call starts only with
// 30 s left and must end 20 s before the deadline, kept for holds; holds need those 20 s.
const DRAFT_TIME_MS = 270_000;
const MIN_CALL_MS = 30_000;
const HOLD_TIME_MS = 20_000;

const noTimesNotice = (reason: string) => `No meeting times were added: ${reason}. Review before sending.`;
const acceptable = (check: TheirTimeCheck) => check.status === "free" || check.status === "held_for_them";
const elapsed = (since: number) => Date.now() - since;

/** A failed calendar call for the log line: its code or status, never its message. */
function errorCode(error: unknown): string {
  const logged = errorForLog(error);
  return typeof logged === "string" ? "unknown" : String(logged.code ?? logged.status ?? "unknown");
}

interface TimesDecision {
  times: TimesState;
  notice?: string;
  /** Set when the calendar couldn't be read. */
  error?: string;
}

async function decideTimes(options: {
  input: WriterInput;
  conversation: Conversation;
  /** Whom the hold is for. */
  meetingWith: { name: string; email: string };
  reading: ReplyReading;
  profiles: MeetingTypeProfile[];
  defaultBookingLink: string;
  timeZone: string;
  now: Date;
}): Promise<TimesDecision> {
  const { input, conversation, reading } = options;
  if (!NEEDS_TIMES.has(reading.needs)) return { times: { kind: "none" } };
  if (!input.mayHold) {
    return { times: input.context.holdsInPlace ? { kind: "kept" } : { kind: "unavailable", reason: NO_HOLDS_HERE } };
  }
  const { email } = options.meetingWith;
  if (!email) return { times: { kind: "unavailable", reason: NO_RECIPIENT }, notice: noTimesNotice(NO_RECIPIENT) };

  try {
    const heldForThem = await listHoldsForReply({ threadId: input.context.replyingTo?.threadId, email });
    const plan = await planTimes({
      reading,
      profiles: options.profiles,
      defaultBookingLink: options.defaultBookingLink,
      conversationText: conversation.allText,
      timeZone: options.timeZone,
      now: options.now,
      heldForThem,
    });
    // The writer can't offer nothing: planTimes gives up this way with no calendar link, and its notice says so.
    if (plan.options.length === 0 && !plan.linkOnly && !plan.theirTimes.some(acceptable)) {
      return { times: { kind: "unavailable", reason: plan.notice ?? "" }, notice: plan.notice };
    }
    return { times: { kind: "plan", plan } };
  } catch (error) {
    if (input.signal.aborted) throw error;
    return {
      times: { kind: "unavailable", reason: CALENDAR_UNREADABLE },
      notice: noTimesNotice(CALENDAR_UNREADABLE),
      error: errorCode(error),
    };
  }
}

/**
 * The whole reply for one email: read the conversation, find times on his
 * calendar, write in his voice, check and fill the draft (retrying with the
 * problems named), then hold exactly the times the draft used. A draft that
 * breaks a rule is never returned.
 */
export async function writeReplyDraft(input: WriterInput): Promise<WriterResult> {
  const started = Date.now();
  const { notes, context, signal } = input;
  const now = currentTime();
  const [timeZone, profiles, aboutYou, settings, defaultBookingLink, voiceExamples] = await Promise.all([
    getSchedulingTimeZone(),
    getMeetingTypeProfiles(),
    loadAboutYou(),
    loadWriterSettings(),
    getSetting(BOOKING_LINK_KEY, "").then((value) => value.trim()),
    getSetting(DRAFT_VOICE_EXAMPLES_KEY, ""),
  ]);
  const effort = input.effort ?? replayContext()?.effort ?? settings.effort;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const count = (used?: OpenAIUsage) => {
    usage.inputTokens += used?.input_tokens ?? 0;
    usage.outputTokens += used?.output_tokens ?? 0;
  };
  const notices: string[] = [];
  let attempts = 0;

  // A replay's comparison case started before the route did.
  const deadline = Math.min(input.startedAt ?? started, replayContext()?.startedAt ?? started) + DRAFT_TIME_MS;
  /** Out of time: the draft fails with what it spent reported and logged, and nothing held. */
  const outOfTime = (step: "read" | "write" | "hold", needs?: string) => {
    const replay = replayContext();
    if (replay) replay.report = Object.assign(replay.report ?? {}, { usage: { ...usage }, usedSlots: [], ...(needs ? { needs } : {}) });
    console.info(
      `[draft-writer] out of time step=${step} attempts=${attempts} totalMs=${elapsed(started)}` +
        ` tokens=${usage.inputTokens}/${usage.outputTokens}`,
    );
    return new DraftTimeoutError();
  };
  /** A model call in the time left, minus what holds need; its own limit still caps it. A timeout is out of time. */
  const inTime = async <T>(step: "read" | "write", call: (callSignal: AbortSignal) => Promise<T>, needs?: string): Promise<T> => {
    const left = deadline - Date.now();
    if (left < MIN_CALL_MS) throw outOfTime(step, needs);
    const callSignal = AbortSignal.any([signal, AbortSignal.timeout(left - HOLD_TIME_MS)]);
    try {
      return await call(callSignal);
    } catch (error) {
      const timedOut = callSignal.aborted || (error instanceof OpenAIRequestError && error.reason === "timeout");
      // His Stop stays a Stop.
      if (timedOut && !signal.aborted) throw outOfTime(step, needs);
      throw error;
    }
  };

  let mark = Date.now();
  const conversation = buildConversation(context);
  const todayLabel = now.toLocaleDateString("en-US", {
    timeZone, weekday: "long", month: "long", day: "numeric", year: "numeric",
  });
  const read = await inTime("read", (callSignal) => readReply({
    conversation, notes, profiles, today: zonedDay(now, timeZone).key, todayLabel, timeZone, signal: callSignal,
  }));
  count(read.usage);
  const { reading } = read;
  const readMs = elapsed(mark);
  // The hold, and so its invite, is for whom the meeting is with: on an introduction,
  // the person introduced when the thread shows them (I5). The reply's recipients stay.
  const meetingWith = meetingPerson(conversation, reading.meetingWith, motionOwnerEmail()) ?? conversation.recipient;
  // A replay reports what every draft spent, a failed one's too.
  const report = (timings: WriterResult["timings"], usedSlots: ProposedTime[]) => {
    const replay = replayContext();
    if (replay) {
      replay.report = Object.assign(replay.report ?? {}, { usage: { ...usage }, timings, usedSlots, needs: reading.needs });
    }
  };

  mark = Date.now();
  const decided = await decideTimes({ input, conversation, meetingWith, reading, profiles, defaultBookingLink, timeZone, now });
  if (decided.notice) notices.push(decided.notice);
  const findMs = elapsed(mark);

  mark = Date.now();
  // What a draft may repeat: the conversation, his notes and About you; the links he shares.
  const allowed = {
    texts: [conversation.allText, notes, aboutYou.text],
    urls: [...aboutYou.links.map((link) => link.url), ...linksIn(notes)],
  };
  const writing: Omit<WriteInput, "times"> = {
    conversation, notes, reading, aboutYou, voiceExamples, tone: normalizeDraftTone(context.tone),
    recipientLine: buildRecipientLine(context), todayLabel, timeZone, effort, signal,
  };
  const attempt = async (times: TimesState, retry?: { problems: string[]; previous?: WrittenReply }) => {
    const { reply, usage: used } = await inTime("write", (callSignal) => {
      attempts += 1;
      return writeReply({ ...writing, times, ...retry, signal: callSignal });
    }, reading.needs);
    count(used);
    return { reply, check: fillReply(reply, times, timeZone, allowed) };
  };
  const checkFailed = () => {
    report({ readMs, findMs, writeMs: elapsed(mark), totalMs: elapsed(started) }, []);
    return new DraftCheckError(CHECK_FAILED);
  };

  let times = decided.times;
  const first = await attempt(times);
  let check: FillResult = first.check;
  if (!check.ok) {
    const second = await attempt(times, { problems: check.problems, previous: first.reply });
    check = second.check;
    if (!check.ok) {
      if (times.kind !== "plan") throw checkFailed();
      // A fresh reply without times, told only what still applies to one: no offer paragraph, no markers.
      const problems = findStrayTimesAndLinks(
        [second.reply.before, second.reply.after].join("\n\n").replace(MARKER, " "),
        allowed,
        { linkMarker: false, timeMarkers: false },
      );
      times = { kind: "unavailable", reason: TIMES_FAILED_CHECK };
      check = (await attempt(times, { problems })).check;
      if (!check.ok) throw checkFailed();
      notices.push(noTimesNotice(TIMES_FAILED_CHECK));
    }
  }
  const { filled } = check;
  const writeMs = elapsed(mark);

  const plan = times.kind === "plan" ? times.plan : null;
  const { accepted } = filled;
  // Every time the draft uses: the offered ones in plan order, then their time when it's free.
  const toHold: ProposedTime[] = [
    ...filled.usedOptions.map(({ start, end }) => ({ start, end })),
    ...(accepted?.status === "free" ? [{ start: accepted.start, end: accepted.end }] : []),
  ];
  let draft = filled.draft;
  let offer: WriterResult["offer"];
  let usedSlots: ProposedTime[] = [];
  let holdError: string | undefined;
  if (plan && toHold.length > 0) {
    signal.throwIfAborted();
    if (deadline - Date.now() < HOLD_TIME_MS) throw outOfTime("hold", reading.needs);
    const holdInput: CreateHoldInput = {
      prospect_name: meetingWith.name.trim() || meetingWith.email.split("@")[0] || "Contact",
      prospect_email: meetingWith.email,
      proposed_times: toHold,
      meeting_mode: plan.meetingMode,
      outreach_channel: "email",
      message_draft: draft,
      source_thread_id: context.replyingTo?.threadId,
      source_subject: context.replyingTo?.subject,
    };
    try {
      await checkHoldAvailability(holdInput);
      const hold = await createCalendarHold(holdInput, signal);
      offer = {
        intro: filled.before, text: filled.offer, outro: filled.after,
        hold, profile: plan.profile, meetingMode: plan.meetingMode, bookingLink: plan.bookingLink,
      };
      usedSlots = toHold;
    } catch (error) {
      if (signal.aborted) throw error;
      // The reply stands without its offer paragraph; a failed create removes the events it made.
      draft = [filled.before, filled.after].filter(Boolean).join("\n\n");
      if (error instanceof HoldAvailabilityChanged) {
        notices.push(CALENDAR_CHANGED);
      } else {
        notices.push(HOLD_FAILED);
        holdError = errorCode(error);
      }
    }
  }
  if (accepted?.status === "held_for_them") {
    notices.push(`${formatSlotLabel(accepted.start, timeZone)} is already held for them. Confirm it from Holds to send the invite.`);
  }
  if (plan?.linkOnly && plan.notice) notices.push(plan.notice);

  const timings = { readMs, findMs, writeMs, totalMs: elapsed(started) };
  report(timings, usedSlots);
  // times= and options= are the times step's decision; attempts=3 means the draft went out without them.
  // error= is the code of a failed calendar read or hold.
  const options = decided.times.kind === "plan" ? decided.times.plan.options.length : 0;
  const calendarError = decided.error ?? holdError;
  console.info(
    `[draft-writer] needs=${reading.needs} times=${decided.times.kind} options=${options} attempts=${attempts}` +
      ` held=${usedSlots.length} readMs=${readMs} findMs=${findMs} writeMs=${writeMs} totalMs=${timings.totalMs}` +
      ` tokens=${usage.inputTokens}/${usage.outputTokens}${calendarError ? ` error=${calendarError}` : ""}`,
  );

  return {
    draft,
    ...(offer ? { offer } : {}),
    ...(notices.length > 0 ? { notice: notices.join(" ") } : {}),
    reading,
    usedSlots,
    timings,
    usage,
    attempts,
  };
}
