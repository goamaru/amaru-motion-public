import { POST as draftPost } from "@/app/api/draft/route";
import { readDraftResponse, type DraftResponse } from "@/lib/ai-draft-http";
import { motionOwnerEmail } from "@/lib/auth-guard";
import { getSchedulingTimeZone } from "@/lib/calendar-busy";
import { lunaCost } from "@/lib/crm/store/usage";
import { holdSlotLine, type DraftContext } from "@/lib/draft-prompt";
import { runReplay, type ReplayOptions, type ReplayReport } from "@/lib/draft-replay";
import { CHECKS } from "@/lib/draft-writer/compare-checks";
import { buildConversation } from "@/lib/draft-writer/conversation";
import { findStrayTimesAndLinks, linksIn } from "@/lib/draft-writer/fill-and-check";
import { formatSlotLabel } from "@/lib/draft-writer/find-times";
import { SAMPLE_CASES, type SampleExpect } from "@/lib/draft-writer/sample-cases";
import { loadAboutYou, type WriterEffort } from "@/lib/draft-writer/writer-settings";
import { splitQuotedEmailText } from "@/lib/email-body-text";
import { buildReplyRecipients } from "@/lib/email-inbox-helpers";
import { getThread, isGoogleApiNotFound, type FullMessage } from "@/lib/google-gmail";
import { formatOption } from "@/lib/hold-email";
import { listHoldsForReply } from "@/lib/hold-manager";
import { getMeetingTypeProfiles } from "@/lib/meeting-types";
import { getSetting } from "@/lib/settings";
import { BOOKING_LINK_KEY } from "@/lib/settings-helpers";

/**
 * The before-and-after check (S23, S24, §12): both writers draft the same
 * reply, replayed as of the email's date with holds off, and each draft gets
 * Motion's automatic checks. The checks are plain code, never a model.
 */
export type CompareCase =
  | { kind: "sample"; id: string }
  | { kind: "thread"; threadId: string; messageId?: string; notes?: string };

export interface CompareCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface CompareDraft {
  draft: string;
  heldTimes: string[];
  notice?: string;
  error?: string;
  ms: number;
  firstTextMs: number;
  tokens?: { input: number; output: number };
  costUsd?: number;
  checks: CompareCheck[];
}

export interface CompareResult {
  id: string;
  title: string;
  asOf: string;
  replyingTo: { from: string; subject: string; date: string };
  /** What he actually sent, when he answered that email. */
  sent?: string;
  old: CompareDraft;
  new: CompareDraft;
}

/** A case that can't be run as asked; the route answers 400 with its message. */
export class CompareCaseError extends Error {}

export { CHECKS };

/** The phrases his voice rules ban (voice.ts, §8). */
export const BANNED_PHRASES = [
  "just checking in",
  "sorry to bother",
  "if you have a chance",
  "whenever works best for you",
  "mutual interest",
] as const;

const APOLOGY = /\b(sorry|apologi[sz]e|apologies)\b/i;
const THANKS_IN_ADVANCE = /\bthank(?:s|\s+you)\s+in\s+advance\b/i;
const LATE_REPLY = /\bthank(?:s|\s+you)\s+for\s+your\s+patience\b/i;
const THANKS = /\bthank(?:s|\s+you)\b/gi;
/** Clock times, "10:00" and "10:00AM" alike, and link schemes keep their colons. */
const CLOCK_TIME = /(?<!\d)\d{1,2}:[0-5]\d(?!\d)/g;
const LINK_SCHEME = /\b(?:[a-z][a-z0-9+.-]*:\/\/|mailto:)/gi;
const PHRASES = BANNED_PHRASES.map((phrase) => ({
  phrase,
  pattern: new RegExp(String.raw`\b${phrase.replace(/ /g, String.raw`\s+`)}\b`, "i"),
}));

/** What in a draft breaks his voice (§8): each problem once, in this order. */
export function voiceProblems(text: string): string[] {
  const problems: string[] = [];
  if (APOLOGY.test(text)) problems.push("Apology");
  if (THANKS_IN_ADVANCE.test(text)) problems.push("Thanks in advance");
  if (LATE_REPLY.test(text)) problems.push("Late-reply line");
  for (const { phrase, pattern } of PHRASES) {
    if (pattern.test(text)) problems.push(`Banned phrase: ${phrase}`);
  }
  if (text.replace(CLOCK_TIME, "").replace(LINK_SCHEME, "").includes(":")) problems.push("Colon");
  if ((text.match(THANKS) ?? []).length >= 2) problems.push("More than one thanks");
  return problems;
}

const isDraft = (message: FullMessage) => Boolean(message.draftId) || Boolean(message.labels?.includes("DRAFT"));
const isHis = (message: FullMessage) => Boolean(message.labels?.includes("SENT"));

/**
 * Where a thread is replayed from: the email he picks; else the last email
 * from them that he answered, so what he sent shows beside the drafts; else
 * their newest. Drafts are never answered or shown.
 */
export function pickReplayPoint(
  thread: FullMessage[],
  messageId?: string
): { replyingTo: FullMessage; upTo: FullMessage[]; sent?: FullMessage } | null {
  const messages = thread.filter((message) => !isDraft(message));
  let index: number;
  if (messageId) {
    index = messages.findIndex((message) => message.id === messageId);
  } else {
    const theirs = messages.flatMap((message, at) => (isHis(message) ? [] : [at]));
    const answered = theirs.filter((at) => messages.slice(at + 1).some(isHis));
    index = answered.at(-1) ?? theirs.at(-1) ?? -1;
  }
  if (index < 0) return null;
  const sent = messages.slice(index + 1).find(isHis);
  return { replyingTo: messages[index], upTo: messages.slice(0, index + 1), ...(sent ? { sent } : {}) };
}

interface Replay {
  id: string;
  title: string;
  asOf: Date;
  notes: string;
  replyingTo: FullMessage;
  upTo: FullMessage[];
  sent?: FullMessage;
  calendar?: ReplayOptions["calendar"];
  holds?: ReplayOptions["holds"];
  /** Made-up cases only. */
  expect?: SampleExpect;
  expectStart?: string;
}

function sampleReplay(id: string): Replay {
  const sample = SAMPLE_CASES.find((candidate) => candidate.id === id);
  const point = sample && pickReplayPoint(sample.thread, sample.replyingToId);
  if (!sample || !point) throw new CompareCaseError("There's no made-up case with that id.");
  return {
    id: sample.id,
    title: sample.title,
    asOf: new Date(sample.asOf),
    notes: sample.notes,
    ...point,
    calendar: sample.calendar,
    // None, not his real ones: listHoldsForReply reads the database when a replay has no holds.
    holds: sample.holds ?? [],
    expect: sample.expect,
    expectStart: sample.expectStart,
  };
}

async function threadReplay(input: { threadId: string; messageId?: string; notes?: string }): Promise<Replay> {
  let thread: FullMessage[];
  try {
    thread = await getThread(input.threadId);
  } catch (error) {
    if (isGoogleApiNotFound(error)) throw new CompareCaseError("Gmail has no thread with that id.");
    throw error;
  }
  const point = pickReplayPoint(thread, input.messageId);
  if (!point) {
    throw new CompareCaseError(input.messageId ? "That email isn't in this thread." : "This thread has no email from them to answer.");
  }
  // S24: the email's date is "today" for both writers.
  const asOf = Date.parse(point.replyingTo.date);
  if (Number.isNaN(asOf)) throw new CompareCaseError("Motion can't read that email's date.");
  return {
    id: input.threadId,
    title: point.replyingTo.subject.trim() || "(no subject)",
    asOf: new Date(asOf),
    notes: input.notes?.trim() ?? "",
    ...point,
  };
}

interface Slot {
  start: string;
  end: string;
}

interface Drafted {
  /** Absent when the draft failed. */
  response?: DraftResponse;
  error?: string;
  /** What the dry-run hold held. */
  held: Slot[];
  ms: number;
  firstTextMs: number;
  report: ReplayReport;
}

/** The draft route is called in-process, so this address is never fetched. */
const DRAFT_URL = "http://localhost/api/draft";

/** The times among a hold's proposed times with a readable start before their end. */
function slotsIn(times: unknown): Slot[] {
  if (!Array.isArray(times)) return [];
  return times.flatMap((time) => {
    const { start, end } = (time ?? {}) as { start?: unknown; end?: unknown };
    return typeof start === "string" && typeof end === "string" && Date.parse(start) < Date.parse(end) ? [{ start, end }] : [];
  });
}

/** What a held draft's hold holds, as the draft route answers it. */
const heldSlotsIn = (data: unknown): Slot[] => slotsIn((data as { hold?: { proposedTimes?: unknown } } | null)?.hold?.proposedTimes);

/**
 * The times already held for them as of then (S20): the holds Motion had made
 * for this thread or address by the email's date, read in the writers' replay
 * as the new writer reads them. A draft may name these though the
 * conversation doesn't.
 */
async function timesHeldForThem(replay: Replay, email: string): Promise<Slot[]> {
  const holds = await runReplay({ asOf: replay.asOf, calendar: replay.calendar, holds: replay.holds }, () =>
    listHoldsForReply({ threadId: replay.replyingTo.threadId, email })
  );
  return holds.flatMap((hold) => slotsIn(hold.proposed_times));
}

/** One writer's draft, through the draft route as the reply card calls it, inside the replay. */
async function draftWith(
  writer: "old" | "new", replay: Replay, body: string, effort: WriterEffort, caseStartedAt: number, signal?: AbortSignal,
): Promise<Drafted> {
  const report: ReplayReport = {};
  const startedAt = Date.now();
  let firstTextAt: number | undefined;
  const timed = (fields: Pick<Drafted, "response" | "error" | "held">): Drafted => {
    const ms = Date.now() - startedAt;
    return { ...fields, ms, firstTextMs: firstTextAt === undefined ? ms : firstTextAt - startedAt, report };
  };
  try {
    const drafted = await runReplay(
      { asOf: replay.asOf, writer, effort, calendar: replay.calendar, holds: replay.holds, report, startedAt: caseStartedAt },
      async () => {
        const answer = await draftPost(new Request(DRAFT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal,
        }));
        // A held draft arrives as JSON; the reply boxes read only its count, so its times are read from a copy.
        const copy = answer.ok && (answer.headers.get("content-type") ?? "").includes("application/json") ? answer.clone() : null;
        const response = await readDraftResponse(answer, (text) => {
          if (firstTextAt === undefined && text.trim()) firstTextAt = Date.now();
        });
        return { response, held: copy ? heldSlotsIn(await copy.json()) : [] };
      }
    );
    return timed(drafted);
  } catch (error) {
    // Stop ends the whole comparison, not one side of it.
    signal?.throwIfAborted();
    return timed({ error: error instanceof Error ? error.message : "The draft failed.", held: [] });
  }
}

interface CheckInput {
  timeZone: string;
  /** The conversation, his notes and About you; the links he shares. */
  allowed: { texts: string[]; urls: string[] };
  /** The times already held for them by then. */
  heldForThem: Slot[];
  /** Every meeting type's link and the default link. */
  bookingLinks: string[];
  /** Made-up cases only. */
  expect?: SampleExpect;
  expectStart?: string;
}

/** The narrow and no-break spaces some ICU versions put before AM and PM, as plain spaces. */
const plainSpaces = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

/**
 * The draft with each held time taken out wherever it is written exactly as
 * Motion writes it: today's prompt line, with its zones and without them (the
 * bullets of today's offer), and the new writer's label. Longest first. Only a
 * whole held time comes out, so its pieces never vouch for another time: what
 * is left is checked against the conversation, his notes and About you alone.
 */
function withoutHeldTimes(draft: string, held: Slot[], timeZone: string): string {
  const written = held.flatMap((slot) => [
    holdSlotLine(slot, timeZone),
    // "• <date> from <start> to <end> <zone>" without its bullet and its zone.
    formatOption(slot, timeZone).replace(/^•\s*/, "").replace(/\s+\S+$/, ""),
    formatSlotLabel(slot.start, timeZone),
  ]);
  return [...new Set(written.map(plainSpaces))]
    .sort((a, b) => b.length - a.length)
    .reduce((text, time) => text.split(time).join(" "), plainSpaces(draft));
}

const outcome = (name: string, problem: string): CompareCheck => (problem ? { name, ok: false, detail: problem } : { name, ok: true });

/** The new writer holds exactly the times its draft offers, and every one of them shows in the draft. */
function heldProblem(draft: string, used: Slot[], held: Slot[], timeZone: string): string {
  const startsOf = (slots: Slot[]) => new Set(slots.map((slot) => Date.parse(slot.start)).filter((start) => !Number.isNaN(start)));
  const usedStarts = startsOf(used);
  const heldStarts = startsOf(held);
  const label = (start: number) => formatSlotLabel(new Date(start).toISOString(), timeZone);
  const usedNotHeld = [...usedStarts].filter((start) => !heldStarts.has(start)).map(label);
  const heldNotUsed = [...heldStarts].filter((start) => !usedStarts.has(start)).map(label);
  const notInDraft = held.map((slot) => formatSlotLabel(slot.start, timeZone)).filter((written) => !draft.includes(written));
  return [
    usedNotHeld.length > 0 ? `Used but not held: ${usedNotHeld.join("; ")}.` : "",
    heldNotUsed.length > 0 ? `Held but not used: ${heldNotUsed.join("; ")}.` : "",
    notInDraft.length > 0 ? `Held but not in the draft: ${notInDraft.join("; ")}.` : "",
  ].filter(Boolean).join(" ");
}

/** A link in the draft that is one of his booking links, compared as the stray check compares links. */
function hasBookingLink(draft: string, bookingLinks: string[]): boolean {
  return linksIn(draft).some((link) => findStrayTimesAndLinks(link, { texts: [], urls: bookingLinks }).length === 0);
}

/** A case that should name a time but doesn't fails, rather than passing unchecked. */
const NO_TIME_TO_CHECK = "This case names no time to check.";

/** Whether the draft did what its row of §6 calls for. */
function matchesProblem(expect: SampleExpect, response: DraftResponse, held: Slot[], input: CheckInput): string {
  const got = held.length === 0 ? "none" : String(held.length);
  const noHold = held.length === 0 ? "" : `Expected no hold, got ${held.length} held time${held.length === 1 ? "" : "s"}.`;
  const label = (start: string) => formatSlotLabel(start, input.timeZone);
  switch (expect) {
    case "offer":
      return held.length === 2 || held.length === 3 ? "" : `Expected 2 or 3 held times, got ${got}.`;
    case "accept":
      if (held.length !== 1) return `Expected 1 held time, got ${got}.`;
      if (!input.expectStart) return NO_TIME_TO_CHECK;
      return Date.parse(held[0].start) === Date.parse(input.expectStart)
        ? ""
        : `Expected the held time to be ${label(input.expectStart)}, got ${label(held[0].start)}.`;
    case "confirm_held": {
      // S20's notice names the time held for them and sends him to the Holds page, with a capital H.
      const notice = response.notice ?? "";
      if (noHold) return noHold;
      if (!/\bHolds\b/.test(notice)) return "Expected a notice pointing to Holds.";
      if (!input.expectStart) return NO_TIME_TO_CHECK;
      return notice.includes(label(input.expectStart)) ? "" : `Expected the notice to name ${label(input.expectStart)}.`;
    }
    case "link_only":
      return noHold || (hasBookingLink(response.draft, input.bookingLinks) ? "" : "Expected the calendar link in the draft.");
    case "plain":
    case "invitation":
      return noHold;
  }
}

function checksFor(writer: "old" | "new", response: DraftResponse, drafted: Drafted, input: CheckInput): CompareCheck[] {
  const strays = findStrayTimesAndLinks(
    withoutHeldTimes(response.draft, [...drafted.held, ...input.heldForThem], input.timeZone),
    input.allowed,
    // Arturo reads these, so no advice about the writer's markers.
    { timeMarkers: false, linkMarker: false }
  );
  const checks = [
    outcome(CHECKS.strays, strays.join(" ")),
    outcome(CHECKS.voice, voiceProblems(response.draft).join(", ")),
  ];
  if (writer === "new") {
    checks.push(outcome(CHECKS.held, heldProblem(response.draft, drafted.report.usedSlots ?? [], drafted.held, input.timeZone)));
  }
  if (input.expect) {
    checks.push(outcome(CHECKS.matches, matchesProblem(input.expect, response, drafted.held, input)));
  }
  return checks;
}

function compareDraft(writer: "old" | "new", drafted: Drafted, input: CheckInput): CompareDraft {
  const { response, report } = drafted;
  const usage = report.usage;
  return {
    draft: response?.draft ?? "",
    heldTimes: drafted.held.map((time) => formatSlotLabel(time.start, input.timeZone)),
    ...(response?.notice ? { notice: response.notice } : {}),
    ...(drafted.error !== undefined ? { error: drafted.error } : {}),
    ms: drafted.ms,
    firstTextMs: drafted.firstTextMs,
    // Only the new writer reports what it used, a failed draft included.
    ...(usage
      ? { tokens: { input: usage.inputTokens, output: usage.outputTokens }, costUsd: lunaCost(usage.inputTokens, usage.outputTokens) }
      : {}),
    checks: response ? checksFor(writer, response, drafted, input) : [],
  };
}

/**
 * Both writers on one case, at once. A failed draft shows its error; Stop
 * (the signal) ends both and rejects. Logs one line, with no email text.
 */
export async function runCompareCase(input: CompareCase, effort: WriterEffort, signal?: AbortSignal): Promise<CompareResult> {
  // The new writer's time counts from here, as it would from the reply card's request (M3).
  const startedAt = Date.now();
  const replay = input.kind === "sample" ? sampleReplay(input.id) : await threadReplay(input);
  // The reply card's request for an empty box, or his notes, to the people his Reply would go to.
  const context: DraftContext = {
    mode: "reply",
    instructionMode: replay.notes ? "notes" : "thread",
    tone: "warm-executive",
    schedulingMode: "offer",
    recipientHeader: buildReplyRecipients(replay.replyingTo, motionOwnerEmail()).join(", "),
    replyingTo: replay.replyingTo,
    thread: replay.upTo,
  };
  const conversation = buildConversation(context);
  const [timeZone, profiles, defaultLink, aboutYou, heldForThem] = await Promise.all([
    getSchedulingTimeZone(),
    getMeetingTypeProfiles(),
    getSetting(BOOKING_LINK_KEY, "").then((value) => value.trim()),
    loadAboutYou(),
    timesHeldForThem(replay, conversation.recipient.email),
  ]);
  const body = JSON.stringify({ message: replay.notes, context });
  const [oldDraft, newDraft] = await Promise.all([
    draftWith("old", replay, body, effort, startedAt, signal),
    draftWith("new", replay, body, effort, startedAt, signal),
  ]);

  const bookingLinks = [...profiles.map((profile) => profile.bookingLink), defaultLink].filter(Boolean);
  const checkInput: CheckInput = {
    timeZone,
    allowed: {
      texts: [conversation.allText, replay.notes, aboutYou.text],
      urls: [...aboutYou.links.map((link) => link.url), ...linksIn(replay.notes), ...bookingLinks],
    },
    heldForThem,
    bookingLinks,
    expect: replay.expect,
    expectStart: replay.expectStart,
  };
  const result: CompareResult = {
    id: replay.id,
    title: replay.title,
    asOf: replay.asOf.toISOString(),
    replyingTo: { from: replay.replyingTo.from, subject: replay.replyingTo.subject, date: replay.replyingTo.date },
    ...(replay.sent ? { sent: splitQuotedEmailText(replay.sent.body).text } : {}),
    old: compareDraft("old", oldDraft, checkInput),
    new: compareDraft("new", newDraft, checkInput),
  };
  console.info(`[draft-compare] case=${replay.id} oldMs=${oldDraft.ms} newMs=${newDraft.ms}`);
  return result;
}
