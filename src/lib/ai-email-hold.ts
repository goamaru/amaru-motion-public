import { completeAssistantText } from "@/lib/assistant-provider";
import {
  defaultMeetingType,
  selectMeetingTypeByKeywords,
  type MeetingTypeProfile,
} from "@/lib/meeting-types";
import {
  looksLikeSchedulingRequest,
  normalizeInstructionMode,
  type DraftContext,
} from "@/lib/draft-prompt";
import { splitQuotedEmailText } from "@/lib/email-body-text";
import { isMeal, mealNamedIn, type Meal } from "@/lib/meal-times";

export interface AiEmailHoldDecision {
  createHold: boolean;
  meetingType: MeetingTypeProfile | null;
  /** Breakfast, lunch, or dinner, which only offers that meal's usual times. */
  meal?: Meal | null;
  reason: string;
}

const DECLINE_SCHEDULING =
  /\b(?:decline|cannot meet|can't meet|do not schedule|don't schedule|no meeting|not interested in (?:a )?(?:meeting|call)|send (?:only )?(?:my|the) (?:calendar|booking) link)\b/i;

const STRONG_SCHEDULING_REQUEST =
  /\b(?:(?:could|can|would|shall|should)\s+(?:we|you|i)\s+(?:find|schedule|set|book|meet|connect|talk)|(?:find|schedule|set|book)\s+(?:a\s+)?(?:time|call|meeting)|what\s+(?:time|day)\s+works|when\s+(?:are|would|can)|availability|free\s+(?:next|this|on|at)|offer\s+(?:some\s+)?times?|propose\s+(?:some\s+)?times?)\b/i;

/** Courtesy phrases that contain scheduling words without asking to meet. */
const SCHEDULING_IDIOMS =
  /\b(?:feel free|(?:thanks|thank you) for your time|at this time|in the meantime|from time to time|(?:full|part)[- ]time|free of charge)\b/gi;

/**
 * What the sender newly wrote. Bodies arrive as HTML with the whole quoted
 * thread inside, so a "quick call?" from last month used to count as a request
 * to schedule today.
 */
function incomingMessageText(context?: DraftContext): string {
  const message = context?.replyingTo;
  if (!message) return "";
  const { text } = splitQuotedEmailText(message.body ?? "");
  return [message.subject ?? "", text || message.snippet || ""]
    .filter(Boolean)
    .join("\n");
}

function planningText(instruction: string, context?: DraftContext): string {
  return [instruction, incomingMessageText(context)]
    .filter(Boolean)
    .join("\n")
    .slice(0, 14_000);
}

function mentionsScheduling(text: string): boolean {
  const withoutIdioms = text.replace(SCHEDULING_IDIOMS, " ");
  return (
    looksLikeSchedulingRequest(withoutIdioms) ||
    STRONG_SCHEDULING_REQUEST.test(withoutIdioms)
  );
}

export function shouldConsiderAutomaticHold(
  instruction: string,
  context?: DraftContext
): boolean {
  const instructionMode = normalizeInstructionMode(context?.instructionMode);
  if (instructionMode !== "brief" && instructionMode !== "notes") return false;
  if (context?.mode === "forward") return false;
  // One email never carries two competing sets of holds.
  if (context?.holdsInPlace || context?.schedulingMode === "manual") return false;
  if (DECLINE_SCHEDULING.test(instruction)) return false;
  // Agreeing to meet is Arturo's decision, in notes and briefs alike. An email
  // that asks to meet is context for the reply, never permission to schedule.
  return mentionsScheduling(instruction);
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? value;
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1));
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseAutomaticHoldDecision(
  raw: string,
  profiles: MeetingTypeProfile[],
  sourceText: string
): AiEmailHoldDecision | null {
  const parsed = parseJsonObject(raw);
  if (!parsed || typeof parsed.createHold !== "boolean") return null;
  if (!parsed.createHold) {
    return {
      createHold: false,
      meetingType: null,
      reason:
        typeof parsed.reason === "string"
          ? parsed.reason.slice(0, 180)
          : "Scheduling does not require proposed times",
    };
  }

  const requestedId =
    typeof parsed.meetingTypeId === "string" ? parsed.meetingTypeId : "";
  const meetingType =
    profiles.find((profile) => profile.enabled && profile.id === requestedId) ??
    selectMeetingTypeByKeywords(sourceText, profiles) ??
    defaultMeetingType(profiles);
  if (!meetingType) return null;

  return {
    createHold: true,
    meetingType,
    meal: isMeal(parsed.meal) ? parsed.meal : "meal" in parsed ? null : undefined,
    reason:
      typeof parsed.reason === "string"
        ? parsed.reason.slice(0, 180)
        : "The reply needs concrete scheduling options",
  };
}

/**
 * @param requestText what may justify holds: only Arturo's own instruction.
 * @param sourceText everything relevant to choosing the meeting type.
 */
function fallbackDecision(
  profiles: MeetingTypeProfile[],
  requestText: string,
  sourceText: string
): AiEmailHoldDecision {
  const createHold =
    STRONG_SCHEDULING_REQUEST.test(requestText) &&
    !DECLINE_SCHEDULING.test(requestText);
  return {
    createHold,
    meetingType: createHold
      ? selectMeetingTypeByKeywords(sourceText, profiles) ??
        defaultMeetingType(profiles)
      : null,
    meal: createHold ? mealNamedIn(requestText) : null,
    reason: createHold
      ? "An explicit scheduling request needs concrete options"
      : "No unresolved request for proposed times was found",
  };
}

export async function decideAutomaticEmailHold(options: {
  instruction: string;
  context?: DraftContext;
  profiles: MeetingTypeProfile[];
}): Promise<AiEmailHoldDecision> {
  const { instruction, context, profiles } = options;
  // Arturo's words decide whether to schedule; the email only informs which
  // meeting type fits.
  const sourceText = planningText(instruction, context);
  if (!shouldConsiderAutomaticHold(instruction, context)) {
    return {
      createHold: false,
      meetingType: null,
      reason: "The draft does not need scheduling holds",
    };
  }

  const availableProfiles = profiles.filter((profile) => profile.enabled);
  if (availableProfiles.length === 0) {
    return {
      createHold: false,
      meetingType: null,
      reason: "No meeting types are enabled",
    };
  }

  const profileLines = availableProfiles.map(
    (profile) =>
      `- ${profile.id}: ${profile.name}; ${profile.durationMinutes} minutes; ${profile.meetingMode}; signals: ${profile.keywords.join(", ") || "none"}`
  );
  const system = `You decide whether an email-writing action should also create calendar holds.

Create holds only when the reply must propose concrete times for an unresolved meeting or call. Do not create them for a confirmed appointment, a booking notification, a decline, a forward, a retrospective mention of a meeting, or when the writer only wants to share a calendar link. Prefer an explicit duration, format, or meeting-type signal from the email. Otherwise choose the default-looking profile.

The writing instruction is Arturo's own notes for this reply, and Arturo's notes decide: create holds only when the notes themselves ask to propose times or set up a meeting. The email is context for choosing the meeting type; on its own it never justifies holds.

Set meal to breakfast, lunch, or dinner when the meeting is that meal, as the notes say or, when they don't, as the email proposes. Otherwise use null.

Available meeting types:
${profileLines.join("\n")}

Return strict JSON only: {"createHold":true|false,"meetingTypeId":"one listed id or empty","meal":"breakfast"|"lunch"|"dinner"|null,"reason":"short reason"}.`;

  try {
    const raw = await completeAssistantText(
      [
        { role: "system", content: system },
        {
          role: "user",
          content: `Writing instruction:\n${instruction}\n\nEmail context:\n${sourceText}`,
        },
      ],
      { temperature: 0.1 }
    );
    const decision =
      parseAutomaticHoldDecision(raw, availableProfiles, sourceText) ??
      fallbackDecision(availableProfiles, instruction, sourceText);
    // The model's null means "not a meal". A meal the notes name fills in
    // only when the model leaves the key out.
    return decision.createHold && decision.meal === undefined
      ? { ...decision, meal: mealNamedIn(instruction) }
      : decision;
  } catch (error) {
    console.error(
      "[ai-email-hold] Meeting-type decision failed; using explicit-signal fallback:",
      error
    );
    return fallbackDecision(availableProfiles, instruction, sourceText);
  }
}
