import type { DraftContext } from "./draft-prompt";
import type { MeetingTypeProfile } from "./meeting-types";
import { planEmailMeeting, MeetingRequestError } from "./email-meeting-plan";
import { suggestCalendarHolds } from "./hold-suggestions";
import { buildHoldEmailOffer } from "./hold-email";
import { writeMeetingReplyOpening } from "./meeting-reply";
import { checkHoldAvailability } from "./hold-availability";
import { createCalendarHold } from "./hold-manager";
import { formatStartTimes } from "./meal-times";
import { isUsDayOff } from "./us-holidays";

/** Whether a date window (YYYY-MM-DD, inclusive) holds a holiday on one of its weekdays. */
function holdsDayOff(from: string, to: string, weekdays: number[]): boolean {
  for (const day = new Date(`${from}T12:00:00Z`); day.toISOString().slice(0, 10) <= to; day.setUTCDate(day.getUTCDate() + 1)) {
    if (weekdays.includes(day.getUTCDay()) && isUsDayOff(day.toISOString().slice(0, 10))) return true;
  }
  return false;
}

/** The same checked options go into the email and Calendar. Nothing is sent. */
export async function createEmailMeetingDraft(options: {
  instruction: string;
  context: DraftContext;
  profiles: MeetingTypeProfile[];
  recipient: { name: string; email: string };
  timeZone: string;
  signal: AbortSignal;
}) {
  if (!options.recipient.name || !options.recipient.email) {
    throw new MeetingRequestError("Add the person's name and email before creating meeting holds.");
  }
  const plan = await planEmailMeeting(options);
  options.signal.throwIfAborted();
  const slots = await suggestCalendarHolds({
    count: 3,
    distinctDaysOnly: true,
    durationMinutes: plan.durationMinutes,
    meetingMode: plan.meetingMode,
    timeZone: options.timeZone,
    dateFrom: plan.dateFrom ?? undefined,
    dateTo: plan.dateTo ?? undefined,
    timeFrom: plan.timeFrom ?? undefined,
    timeTo: plan.timeTo ?? undefined,
    startTimes: plan.startTimes,
    weekdays: plan.weekdays,
  });
  if (slots.length !== 3) {
    const dates = `${slots.length} available date${slots.length === 1 ? "" : "s"}`;
    // Holidays are never offered. Said so, "only 1 date" doesn't read as a busy week.
    const holidays = plan.dateFrom && plan.dateTo && holdsDayOff(plan.dateFrom, plan.dateTo, plan.weekdays)
      ? " (holidays are left out)" : "";
    throw new MeetingRequestError(plan.meal && plan.startTimes
      ? `Only ${dates} fit ${plan.meal} at ${formatStartTimes(plan.startTimes)}${plan.meetingMode === "in_person" ? " with travel time" : ""}${holidays}. Widen the dates, or name the times you want. No holds were created.`
      : `Only ${dates} fit the requested window and travel time${holidays}. Widen the dates or change the meeting length. No holds were created.`);
  }
  options.signal.throwIfAborted();
  const emailIntro = await writeMeetingReplyOpening({
    context: options.context,
    notes: options.instruction,
    meetingTypeName: plan.profile.name,
    prospectName: options.recipient.name,
  });
  const emailOffer = buildHoldEmailOffer({
    prospectName: options.recipient.name,
    slots,
    durationMinutes: plan.durationMinutes,
    meetingMode: plan.meetingMode,
    timeZone: options.timeZone,
    bookingLink: plan.profile.bookingLink,
    optionalBookingLink: true,
    senderName: "",
    contextualOpening: true,
  });
  const draft = `${emailIntro}\n\n${emailOffer}`;
  const input = {
    prospect_name: options.recipient.name,
    prospect_email: options.recipient.email,
    proposed_times: slots,
    meeting_mode: plan.meetingMode,
    outreach_channel: "email" as const,
    message_draft: draft,
  };
  // Wording may take time. Recheck after generation, before any mutation.
  await checkHoldAvailability(input);
  options.signal.throwIfAborted();
  const hold = await createCalendarHold(input, options.signal);
  return {
    draft, emailIntro, emailOffer,
    hold: { id: hold.id, status: hold.status, proposedTimes: hold.proposed_times, expiresAt: hold.expires_at },
    meetingType: { ...plan.profile, durationMinutes: plan.durationMinutes, meetingMode: plan.meetingMode },
  };
}
