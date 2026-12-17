import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  completeAssistantText,
  streamAssistantText,
} from "@/lib/assistant-provider";
import { decideAutomaticEmailHold } from "@/lib/ai-email-hold";
import {
  DRAFT_TEMPERATURE,
  asksForBookingLink,
  buildSystemPrompt,
  gatherDraftFacts,
  normalizeInstructionMode,
  type DraftContext,
} from "@/lib/draft-prompt";
import {
  getMeetingTypeProfiles,
  selectMeetingTypeByKeywords,
  type MeetingTypeProfile,
} from "@/lib/meeting-types";
import {
  DEFAULT_BUSINESS_DAY_WINDOW,
  DEFAULT_MIN_LEAD_BUSINESS_DAYS,
  suggestCalendarHolds,
} from "@/lib/hold-suggestions";
import {
  HoldEmailValidationError,
  normalizeBookingLink,
} from "@/lib/hold-email";
import { createCalendarHold, HoldValidationError } from "@/lib/hold-manager";
import { draftRecipientAddress } from "@/lib/draft-recipient";
import { holdRecipientFromHeader } from "@/lib/email-holds";
import { getContactProfile } from "@/lib/hubspot";
import { draftNoticeHeaders } from "@/lib/ai-draft-http";
import { replayContext } from "@/lib/draft-replay";
import { pickWriter, writerResponse } from "@/lib/draft-writer/pick-writer";
import { writeReplyDraft } from "@/lib/draft-writer/write-reply-draft";
import { loadAboutYou } from "@/lib/draft-writer/writer-settings";
import { errorCodeForLog } from "@/lib/log-error";
import { canDraftFromThread } from "@/lib/email-writing-context";
import { explicitlyRequestsHolds, mayAskForMeetingTimes } from "@/lib/email-scheduling-request";
import { emailAsksForMeetingTimes, notesAskForMeetingTimes } from "@/lib/email-scheduling-intent";
import { splitQuotedEmailText } from "@/lib/email-body-text";
import { extractEmail } from "@/lib/email-addresses";
import { createEmailMeetingDraft } from "@/lib/email-meeting-draft";
import { MeetingRequestError } from "@/lib/email-meeting-plan";
import { HoldAvailabilityChanged } from "@/lib/hold-availability";
import { formatStartTimes, mealStartTimes, type Meal } from "@/lib/meal-times";

const REQUIRED_HOLD_OPTIONS = 3;

interface HoldPreparation {
  profile: MeetingTypeProfile;
  recipient: { name: string; email: string };
  bookingLink: string;
  slots: Awaited<ReturnType<typeof suggestCalendarHolds>>;
}

/** Why holds were not created. The reply is still written — without times. */
interface SkippedHolds {
  notice: string;
  bookingLink?: string;
}

/**
 * Select the exact slots to hold, or say why that is not possible. A missing
 * link, a busy week, or an unreadable calendar used to fail the whole request,
 * so asking the AI to write a reply produced no reply at all.
 */
async function prepareHolds(options: {
  profile: MeetingTypeProfile;
  recipient: { name: string; email: string };
  timeZone: string;
  meal?: Meal | null;
}): Promise<HoldPreparation | SkippedHolds> {
  const { profile, recipient, timeZone, meal } = options;
  const meeting = `${profile.durationMinutes}-minute ${profile.name}`;
  const startTimes = meal ? mealStartTimes(meal, profile.durationMinutes) : undefined;
  const noTimes = "The reply doesn't offer specific times.";

  if (!recipient.name) {
    return {
      notice: `No holds were created: Motion couldn't tell who the ${meeting} is with. ${noTimes}`,
    };
  }

  let bookingLink: string;
  try {
    bookingLink = normalizeBookingLink(profile.bookingLink);
  } catch (error) {
    if (!(error instanceof HoldEmailValidationError)) throw error;
    return {
      notice: `No holds were created: the ${profile.name} meeting type needs a booking link in Settings. ${noTimes}`,
    };
  }

  let slots: HoldPreparation["slots"];
  try {
    slots = await suggestCalendarHolds({
      durationMinutes: profile.durationMinutes,
      count: REQUIRED_HOLD_OPTIONS,
      businessDays: DEFAULT_BUSINESS_DAY_WINDOW,
      minLeadBusinessDays: DEFAULT_MIN_LEAD_BUSINESS_DAYS,
      distinctDaysOnly: true,
      meetingMode: profile.meetingMode,
      timeZone,
      startTimes,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    console.error("[draft] Hold slot lookup failed:", reason);
    return {
      notice: `No holds were created: your calendar couldn't be read (${reason.slice(0, 120)}). ${noTimes}`,
      bookingLink,
    };
  }

  if (slots.length !== REQUIRED_HOLD_OPTIONS) {
    const lastDay = DEFAULT_MIN_LEAD_BUSINESS_DAYS + DEFAULT_BUSINESS_DAY_WINDOW - 1;
    return {
      notice: `No holds were created: only ${slots.length} open day${slots.length === 1 ? "" : "s"} ${DEFAULT_MIN_LEAD_BUSINESS_DAYS}–${lastDay} business days out fit a ${meeting}${meal && startTimes ? ` for ${meal} at ${formatStartTimes(startTimes)}` : ""}. ${noTimes}`,
      bookingLink,
    };
  }

  return { profile, recipient, bookingLink, slots };
}

/**
 * Whether HubSpot's record of something can be shown: always, except in a
 * replay, where only what had happened by the replay's date shows. HubSpot's
 * history runs to today, so a replayed thread would show today's writer the
 * reply he actually sent. Undated or unreadable records never show there.
 */
function happenedBy(timestamp: string | null | undefined, asOf: Date | undefined): boolean {
  if (!asOf) return true;
  const at = Date.parse(timestamp ?? "");
  return !Number.isNaN(at) && at <= asOf.getTime();
}

/** The line mail apps put above a forwarded message. */
const FORWARDED = /^\s*(?:-{2,}\s*Forwarded message\s*-{2,}|Begin forwarded message:)\s*$/im;

/**
 * Whether the email a first draft answers asks Arturo for times. Only the
 * person the reply goes to can ask: on his own unanswered follow-up the
 * newest words are his, and a forward's ask is someone else's (the holds
 * would carry the forwarder's name). Only the newest words count, never the
 * quoted history or a reply's subject, which repeats the thread's first
 * message; the AI is asked only when they talk about meeting at all.
 */
async function emailAsksForTimes(
  context: DraftContext,
  recipient: { email: string }
): Promise<boolean> {
  const message = context.replyingTo;
  if (!message || !recipient.email) return false;
  if (extractEmail(message.from).toLowerCase() !== recipient.email.toLowerCase()) return false;
  const subject = message.subject ?? "";
  const text = splitQuotedEmailText(message.body ?? "").text;
  if (/^\s*fwd?\s*:/i.test(subject) || FORWARDED.test(text)) return false;
  if (!mayAskForMeetingTimes(text)) return false;
  return emailAsksForMeetingTimes({ subject, text });
}

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/draft
 * Lightweight AI drafting endpoint. Streams from the configured assistant
 * backend. Does NOT save to chat_messages so drafts don't pollute chat history.
 *
 * Required body params:
 *   message: string      — user instruction; may be empty in thread mode
 *
 * Optional body params:
 *   context: {
 *     thread?: FullMessage[]       — full thread messages for context
 *     replyingTo?: FullMessage     — the specific message being replied to / forwarded
 *     mode?: "reply" | "forward" | "new"
 *     instructionMode?: "brief" | "polish" | "notes" | "boss_test" | "thread" — how to read `message`
 *     recipientHeader?: string               — To line of new mail or a reply
 *   }
 *
 * Responds with streamed text, or JSON `{ draft, hold, meetingType }` when
 * calendar holds were created. When holds were wanted but could not be made,
 * the reply is still streamed and the reason travels in the
 * X-Motion-Draft-Notice header (see ai-draft-http.ts). With the new writer's
 * switch on, a reply arrives whole instead (pick-writer.ts): text, or that
 * JSON plus emailIntro, emailOffer and emailOutro when it held times.
 */
export async function POST(req: Request) {
  // The new writer's time counts from here (M3).
  const startedAt = Date.now();
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const body = await req.json();
    let prompt = typeof body.message === "string" ? body.message.trim() : "";
    // His own words: the new writer never sees thread mode's stock request below.
    const notes = prompt;

    // The mode comes from our own UI, but normalize it anyway: an unknown value
    // degrades to "brief" rather than failing the request.
    const context: DraftContext | undefined = body.context
      ? {
          ...body.context,
          instructionMode: normalizeInstructionMode(body.context.instructionMode),
        }
      : undefined;

    if (context?.instructionMode === "thread") {
      if (!canDraftFromThread(context)) {
        return NextResponse.json(
          { error: "An email to reply to is required to draft from the conversation" },
          { status: 400 }
        );
      }
      // A first draft answers the email he chose. It may offer held times
      // only where the box can keep holds and has none (the client's
      // "offer"), and only when that email asks him for times (below). Any
      // other flag, a stale client's included, writes without times.
      context.schedulingMode = context.schedulingMode === "offer" && !context.holdsInPlace ? "offer" : "manual";
      prompt ||= "Draft a reply to the selected email using the conversation. Leave any unknown answers as clearly bracketed placeholders for me to fill in.";
    }
    if (!prompt) {
      return NextResponse.json({ error: "Message is required" }, { status: 400 });
    }

    const choice = await pickWriter(context);
    if (choice.writer === "new") {
      // pickWriter picks the new writer only for a reply, so the context is there.
      return writerResponse(
        await writeReplyDraft({ notes, context: context!, mayHold: choice.mayHold, signal: req.signal, startedAt }),
      );
    }
    // On another AI backend a reply is written without times, and the notice says why (S18).
    if (choice.forceManual && context) context.schedulingMode = "manual";

    // A client flag alone never grants permission. Polishing and quoted
    // incoming text cannot authorize calendar writes; his notes can, and so
    // can his choosing Write with AI on an empty reply to an email that asks
    // him for times.
    const fromThread = context?.instructionMode === "thread";
    const writingNotes = ["brief", "notes"].includes(context?.instructionMode ?? "brief");
    const draftRecipient = holdRecipientFromHeader(draftRecipientAddress(context));
    if (context?.schedulingMode === "offer") {
      // Notes that may ask for times in their own words ("propose a few
      // dates"): the AI reads the notes alone and decides. An empty box asks
      // instead whether the email he is answering asks him for times. A no
      // only writes.
      const asks = fromThread
        ? await emailAsksForTimes(context, draftRecipient)
        : writingNotes && mayAskForMeetingTimes(prompt) && (await notesAskForMeetingTimes(prompt));
      if (req.signal.aborted) return new Response(null, { status: 499 });
      if (asks && context.holdsInPlace) {
        throw new MeetingRequestError("This draft already has meeting holds. Release them before requesting a new set.");
      }
      context.schedulingMode = asks ? "requested" : "manual";
    } else if (context?.schedulingMode === "requested") {
      if (!writingNotes || !explicitlyRequestsHolds(prompt)) {
        context.schedulingMode = "manual";
      } else if (context.holdsInPlace) {
        throw new MeetingRequestError("This draft already has meeting holds. Release them before requesting a new set.");
      }
    }
    const [profiles, baseFacts, contactProfile] = await Promise.all([
      context?.schedulingMode === "manual" ? Promise.resolve([]) : getMeetingTypeProfiles(),
      // Scheduling facts are added only after exact slots are selected. The
      // draft must never offer a merely-open window that was not also held.
      gatherDraftFacts({ instruction: "" }),
      draftRecipient.email
        ? getContactProfile(draftRecipient.email).catch((error) => {
            console.error("[draft] Contact context unavailable:", error);
            return null;
          })
        : Promise.resolve(null),
    ]);
    let timesNotice: string | undefined;
    if (context?.schedulingMode === "requested") {
      try {
        return NextResponse.json(await createEmailMeetingDraft({
          // An empty box has no notes: the meeting is read from the email.
          instruction: fromThread ? "" : prompt, context, profiles, recipient: draftRecipient,
          timeZone: baseFacts.timeZone, signal: req.signal,
        }));
      } catch (error) {
        // Notes that asked for times get the reason in place of a reply. An
        // empty box still gets its reply, without times, and the reason:
        // nothing stays held after a failure (a failed hold deletes its
        // events), and the reply written instead names no times.
        if (!fromThread || req.signal.aborted) throw error;
        context.schedulingMode = "manual";
        const known = error instanceof MeetingRequestError || error instanceof HoldAvailabilityChanged;
        const reason = error instanceof Error ? error.message : "unknown error";
        if (!known) console.error("[draft] Times couldn't be added to a first draft:", reason);
        timesNotice = known
          ? `Draft ready, without meeting times. ${reason} Fill in any bracketed details and review before sending.`
          : `Draft ready, without meeting times: they couldn't be added (${reason.slice(0, 120)}). Fill in any bracketed details and review before sending.`;
      }
    }
    const asOf = replayContext()?.asOf;
    const lastContactedAt = contactProfile?.contact?.lastContactedAt ?? null;
    const contextualFacts = contactProfile?.found
      ? {
          ...baseFacts,
          contactHistory: {
            name: [
              contactProfile.contact?.firstName,
              contactProfile.contact?.lastName,
            ]
              .filter(Boolean)
              .join(" "),
            jobTitle: contactProfile.contact?.jobTitle ?? "",
            company:
              contactProfile.company?.name ??
              contactProfile.contact?.company ??
              "",
            lifecycleStage: contactProfile.contact?.lifecycleStage ?? "",
            lastContactedAt: happenedBy(lastContactedAt, asOf) ? lastContactedAt : null,
            deals: contactProfile.deals.map((deal) => ({
              name: deal.name,
              stage: deal.stage,
            })),
            recentActivity: contactProfile.recentActivity
              .filter((activity) => happenedBy(activity.timestamp, asOf))
              .map((activity) => ({
                type: activity.type,
                subject: activity.subject,
                body: activity.body,
                timestamp: activity.timestamp,
              })),
          },
        }
      : baseFacts;
    const holdDecision = context?.schedulingMode === "manual"
      ? { createHold: false, meetingType: null, reason: "Writing preview" }
      : await decideAutomaticEmailHold({
          instruction: prompt,
          context,
          profiles,
        });

    const holdPlan =
      holdDecision.createHold && holdDecision.meetingType
        ? await prepareHolds({
            profile: holdDecision.meetingType,
            recipient: draftRecipient,
            timeZone: contextualFacts.timeZone,
            meal: holdDecision.meal,
          })
        : undefined;
    const holdPreparation =
      holdPlan && "slots" in holdPlan ? holdPlan : undefined;
    const skippedHolds = holdPlan && "notice" in holdPlan ? holdPlan : undefined;
    const notice = [choice.notice, skippedHolds?.notice ?? timesNotice].filter(Boolean).join(" ") || undefined;

    // A reply without holds offers the link of the meeting it describes, so
    // a 1-hour lunch doesn't carry the default 30-minute link. A writing
    // preview reads meeting types only when the notes ask for the link, and
    // falls back to the default link if Settings can't be read.
    const linkProfiles = context?.schedulingMode !== "manual"
      ? profiles
      : asksForBookingLink(prompt)
        ? await getMeetingTypeProfiles().catch((error) => {
            console.error("[draft] Meeting types unavailable; using the default link:", error);
            return [];
          })
        : [];
    const describedLink =
      (holdDecision.meetingType ??
        selectMeetingTypeByKeywords(
          [prompt, context?.replyingTo?.subject ?? ""].join("\n"),
          linkProfiles
        ))?.bookingLink || contextualFacts.bookingLink;

    // Held slots are the only times a draft may offer. When holds were skipped
    // the reply still acknowledges scheduling, and the FACTS block tells the
    // model to follow up with times rather than invent one.
    const facts = holdPreparation
      ? {
          ...contextualFacts,
          bookingLink: holdPreparation.bookingLink,
          schedulingRequested: true,
          calendarHolds: {
            meetingTypeName: holdPreparation.profile.name,
            durationMinutes: holdPreparation.profile.durationMinutes,
            meetingMode: holdPreparation.profile.meetingMode,
            slots: holdPreparation.slots.map((slot) => ({
              start: slot.start,
              end: slot.end,
            })),
          },
        }
      : skippedHolds
        ? {
            ...contextualFacts,
            bookingLink: skippedHolds.bookingLink ?? describedLink,
            schedulingRequested: true,
          }
        : { ...contextualFacts, bookingLink: describedLink };

    // New emails and forwards get the new voice and About you (S16). If About
    // you can't be read, this request keeps today's voice.
    let voiceOptions: Parameters<typeof buildSystemPrompt>[3];
    if (choice.newVoice) {
      try {
        voiceOptions = { voice: "new", aboutYou: await loadAboutYou() };
      } catch (error) {
        console.error(`[draft] About you unavailable, using today's voice error=${errorCodeForLog(error)}`);
      }
    }

    const messages: Array<{
      role: "system" | "user" | "assistant";
      content: string;
    }> = [
      {
        role: "system",
        content: voiceOptions
          ? buildSystemPrompt(context, facts, prompt, voiceOptions)
          : buildSystemPrompt(context, facts, prompt),
      },
      { role: "user", content: prompt },
    ];

    if (holdPreparation) {
      // Buffer the hold-writing path so the calendar mutation happens only
      // after a complete draft exists. If either half fails, the UI receives
      // neither a misleading draft nor a false success state.
      const draft = await completeAssistantText(messages, {
        temperature: DRAFT_TEMPERATURE,
      });
      if (req.signal.aborted) {
        return new Response(null, { status: 499 });
      }

      const hold = await createCalendarHold({
        prospect_name: holdPreparation.recipient.name,
        prospect_email: holdPreparation.recipient.email || undefined,
        proposed_times: holdPreparation.slots,
        meeting_mode: holdPreparation.profile.meetingMode,
        outreach_channel: "email",
        message_draft: draft,
      });

      return NextResponse.json({
        draft,
        hold: {
          id: hold.id,
          status: hold.status,
          proposedTimes: hold.proposed_times,
          expiresAt: hold.expires_at,
        },
        meetingType: {
          id: holdPreparation.profile.id,
          name: holdPreparation.profile.name,
          durationMinutes: holdPreparation.profile.durationMinutes,
          meetingMode: holdPreparation.profile.meetingMode,
          bookingLink: holdPreparation.bookingLink,
        },
      });
    }

    const stream = await streamAssistantText(messages, {
      temperature: DRAFT_TEMPERATURE,
    });

    const transformedStream = new ReadableStream({
      async start(controller) {
        const reader = stream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(new TextEncoder().encode(value));
          }
          controller.close();
        } catch (err) {
          console.error("[draft] Stream error:", err);
          controller.error(err);
        }
      },
    });

    return new Response(transformedStream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Transfer-Encoding": "chunked",
        "Cache-Control": "no-cache",
        ...(notice ? draftNoticeHeaders(notice) : {}),
      },
    });
  } catch (error) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    const message =
      error instanceof Error ? error.message : "Draft request failed";
    console.error("[draft] Error:", message);
    return NextResponse.json(
      { error: message },
      {
        status:
          error instanceof HoldEmailValidationError ||
          error instanceof HoldValidationError ||
          error instanceof MeetingRequestError ||
          error instanceof HoldAvailabilityChanged
            ? 400
            : 500,
      }
    );
  }
}
