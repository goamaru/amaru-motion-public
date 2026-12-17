import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  buildHoldEmailDraft,
  buildHoldEmailOffer,
  HoldEmailValidationError,
  normalizeBookingLink,
} from "@/lib/hold-email";
import {
  DEFAULT_BUSINESS_DAY_WINDOW,
  DEFAULT_MIN_LEAD_BUSINESS_DAYS,
  suggestCalendarHolds,
} from "@/lib/hold-suggestions";
import { getSetting } from "@/lib/settings";
import { BOOKING_LINK_KEY, EMAIL_FROM_NAME_KEY } from "@/lib/settings-helpers";
import { getSchedulingTimeZone } from "@/lib/calendar-busy";
import { writeMeetingReplyOpening } from "@/lib/meeting-reply";
import type { DraftContext } from "@/lib/draft-prompt";
import type { MeetingMode } from "@/lib/types";
import { errorForLog } from "@/lib/log-error";
import { formatStartTimes, isMeal, mealStartTimes } from "@/lib/meal-times";

export const maxDuration = 300;

const ALLOWED_DURATIONS = new Set([30, 45, 60]);
/* Prospects need runway to reply, so the search window is business days
   3 through 7 — never tomorrow. */
const BUSINESS_DAYS_TO_SEARCH = DEFAULT_BUSINESS_DAY_WINDOW;
const FIRST_ELIGIBLE_DAY = DEFAULT_MIN_LEAD_BUSINESS_DAYS;
const LAST_ELIGIBLE_DAY = FIRST_ELIGIBLE_DAY + BUSINESS_DAYS_TO_SEARCH - 1;
const REQUIRED_OPTIONS = 3;

interface PrepareHoldBody {
  prospect_name?: unknown;
  duration_minutes?: unknown;
  booking_link?: unknown;
  meeting_mode?: unknown;
  /** Breakfast, lunch, or dinner: only that meal's usual start times. */
  meal?: unknown;
  write_reply?: boolean;
  meeting_type_name?: string;
  draft_notes?: string;
  conversation_excerpt?: string;
  include_signoff?: boolean;
  draft_context?: DraftContext;
}

export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = (await req.json()) as PrepareHoldBody;
    const prospectName =
      typeof body.prospect_name === "string" ? body.prospect_name.trim() : "";
    const durationMinutes = Number(body.duration_minutes);
    const submittedBookingLink =
      typeof body.booking_link === "string" ? body.booking_link : "";
    const meetingMode: MeetingMode =
      body.meeting_mode === "in_person" ? "in_person" : "zoom";

    if (
      body.meeting_mode !== undefined &&
      body.meeting_mode !== "zoom" &&
      body.meeting_mode !== "in_person"
    ) {
      throw new HoldEmailValidationError("Choose Zoom or In person");
    }

    if (!prospectName) {
      throw new HoldEmailValidationError("Enter the person's name");
    }
    if (!ALLOWED_DURATIONS.has(durationMinutes)) {
      throw new HoldEmailValidationError("Choose a 30, 45, or 60 minute meeting");
    }
    if (body.meal != null && !isMeal(body.meal)) {
      throw new HoldEmailValidationError("Choose breakfast, lunch, or dinner");
    }
    const meal = isMeal(body.meal) ? body.meal : null;
    const startTimes = meal ? mealStartTimes(meal, durationMinutes) : undefined;

    const bookingLink = normalizeBookingLink(
      submittedBookingLink || (await getSetting(BOOKING_LINK_KEY))
    );
    const timeZone = await getSchedulingTimeZone();
    const slots = await suggestCalendarHolds({
      durationMinutes,
      count: REQUIRED_OPTIONS,
      businessDays: BUSINESS_DAYS_TO_SEARCH,
      distinctDaysOnly: true,
      meetingMode,
      timeZone,
      startTimes,
    });

    if (slots.length !== REQUIRED_OPTIONS) {
      return NextResponse.json(
        {
          error: `Only ${slots.length} open date${slots.length === 1 ? " was" : "s were"} found${meal && startTimes ? ` for ${meal} at ${formatStartTimes(startTimes)}` : ""} between ${FIRST_ELIGIBLE_DAY} and ${LAST_ELIGIBLE_DAY} business days from today. No holds were created.`,
        },
        { status: 409 }
      );
    }

    const senderName = await getSetting(EMAIL_FROM_NAME_KEY, "Arturo");
    const emailOptions = {
      prospectName,
      slots,
      durationMinutes,
      bookingLink,
      senderName,
      timeZone,
      meetingMode,
      contextualOpening: body.write_reply === true,
    };

    if (req.signal.aborted) return new Response(null, { status: 499 });
    const emailIntro = body.write_reply === true ? await writeMeetingReplyOpening({
      context: body.draft_context,
      conversationExcerpt: typeof body.conversation_excerpt === "string" ? body.conversation_excerpt : undefined,
      notes: typeof body.draft_notes === "string" ? body.draft_notes : "",
      meetingTypeName: `${meal ? `${meal} (` : ""}${typeof body.meeting_type_name === "string" ? body.meeting_type_name : "meeting"}${meal ? ")" : ""}`,
      prospectName,
    }) : undefined;
    if (req.signal.aborted) return new Response(null, { status: 499 });
    const emailOffer = buildHoldEmailOffer(emailOptions);

    return NextResponse.json({
      slots,
      ...(emailIntro ? { emailIntro } : {}),
      emailDraft: emailIntro ? `${emailIntro}\n\n${emailOffer}${body.include_signoff === true ? `\n\nBest,\n${senderName}` : ""}` : buildHoldEmailDraft(emailOptions),
      emailOffer,
      bookingLink,
      durationMinutes,
      businessDays: BUSINESS_DAYS_TO_SEARCH,
      timeZone,
      meetingMode,
      protectedMinutes: meetingMode === "in_person" ? 180 : durationMinutes,
    });
  } catch (error) {
    if (error instanceof HoldEmailValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[holds/prepare] failed:", errorForLog(error));
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not find three calendar options",
      },
      { status: 503 }
    );
  }
}
