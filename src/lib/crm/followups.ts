import { addDays, businessDays, dayInNewYork, nextBusinessDay } from "./dates";
export interface FollowupFacts {
  is_business: boolean | null;
  hidden: boolean;
  archived_at: string | null;
  closed_at: string | null;
  /** Why it was closed. "no_action" and "deleted" close it for good (D36). */
  closed_reason?: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  human_outbound_count: number;
  needs_reply: boolean | null;
  followup_needed?: boolean | null;
  ai_status: string;
  snoozed_until: string | null;
  snoozed_at?: string | null;
  wait_until: string | null;
  wait_reason: string | null;
  /** The last message the latest finished sort had seen. */
  wait_based_on?: string | null;
  /** That message was the user's own auto-reply, which sorts read before
   * those were left out: the time away it gave is the user's, not theirs. */
  wait_from_own_auto_reply?: boolean | null;
  meeting_end?: string | null;
  resume_due?: string | null;
  followup_cycle_started_at?: string | null;
  /** The user sent a reply from Motion, or said they replied another way:
   * they are waiting on an answer, whatever the sorter makes of the reply. */
  reply_confirmed_at?: string | null;
  /** "I replied another way": a booking link, a new thread or a call. It
   * counts as a reach-out for the clock, though no email records it. */
  replied_elsewhere_at?: string | null;
}
export interface Followup {
  state:
    | "your_move"
    | "needs_review"
    | "waiting"
    | "scheduled"
    | "gone_quiet"
    | "closed"
    | "none";
  bucket: "your_move" | "follow_up" | "coming_up" | "needs_review" | null;
  due_on: string | null;
  nudge_number: number;
  reason: string;
  /** The wait comes from the user's own confirmed reply, not the sorter. */
  user_confirmed?: boolean;
  /** Back from time away: the day they said they'd be back. */
  back_on?: string;
}
export function deriveFollowup(
  f: FollowupFacts,
  today = dayInNewYork(),
  rhythm = [4, 7, 14],
  quietDays = 90,
  now = new Date(),
): Followup {
  const inbound = f.last_inbound_at,
    outbound = latestTouch(f),
    latestInbound = theyWroteLast(f);
  // A reply sent from Motion, or "I replied another way", says the user is
  // waiting on an answer. Until one comes, every state is theirs, not the
  // sorter's: a reminder they changed included.
  const confirmed = !latestInbound && after(f.reply_confirmed_at, inbound);
  const answered = sortHolds(f);
  // Their time away brings its own reminder, three working days after
  // they're back, instead of the reach-out filed for the day itself.
  const away = f.wait_reason === "out_of_office" && !!f.wait_until,
    wait = countedWait(f),
    resume = away ? null : f.resume_due;
  const state = (
    name: Followup["state"],
    bucket: Followup["bucket"],
    due_on: string | null,
    reason: string,
    nudge_number = 0,
  ): Followup => ({
    state: name,
    bucket,
    due_on,
    reason,
    nudge_number,
    ...(confirmed ? { user_confirmed: true } : {}),
  });
  if (f.hidden || f.archived_at || f.is_business === false)
    return state("none", null, null, "Hidden or outside business tracking");
  // Closed for good, their later emails bring nothing back. His own reach-out
  // after the close does: their answer to something he sent always shows.
  if (
    f.closed_at &&
    ((closedForGood(f) && !after(outbound, f.closed_at)) ||
      !inbound ||
      Date.parse(inbound) <= Date.parse(f.closed_at))
  )
    return state("closed", null, null, "Done");
  const freshAfter = (when?: string | null) =>
    latestInbound && !!when && Date.parse(inbound!) > Date.parse(when);
  if (f.snoozed_until && f.snoozed_until > today && !freshAfter(f.snoozed_at))
    return state("scheduled", "coming_up", f.snoozed_until, "Snoozed");
  if (wait && wait > today && !freshAfter(f.wait_based_on))
    return state(
      "scheduled",
      "coming_up",
      wait,
      away ? "Away until this date" : "Agreed follow-up date",
    );
  if (
    latestInbound &&
    (!answered || f.needs_reply == null || f.followup_needed == null)
  )
    return state(
      "needs_review",
      "needs_review",
      null,
      "Response needed has not been confirmed",
    );
  if (latestInbound && f.needs_reply === true)
    return state(
      "your_move",
      "your_move",
      nextBusinessDay(dayInNewYork(inbound!)),
      "A human reply needs your response",
    );
  if (
    f.meeting_end &&
    dayInNewYork(f.meeting_end) >= today &&
    Date.parse(f.meeting_end) > now.getTime()
  )
    return state(
      "scheduled",
      "coming_up",
      dayInNewYork(f.meeting_end),
      "Meeting scheduled",
    );
  if (resume && resume <= today)
    return state("waiting", "follow_up", resume, "Time to resume contact");
  if (resume && resume > today)
    return state("scheduled", "coming_up", resume, "Follow-up scheduled");
  if (outbound && !latestInbound) {
    // A date picked after the latest reach-out is the user's own reminder: it
    // comes due that day, even before the usual nudge.
    if (
      f.snoozed_until &&
      f.snoozed_at &&
      Date.parse(f.snoozed_at) >= Date.parse(outbound)
    )
      return state(
        "waiting",
        "follow_up",
        f.snoozed_until,
        "Reminder date you picked",
      );
    if (!confirmed && (!answered || f.followup_needed == null))
      return state(
        "needs_review",
        "needs_review",
        null,
        "An outstanding request has not been confirmed",
      );
    if (!confirmed && !f.followup_needed)
      return state("none", null, null, "No outstanding request or commitment");
    // Back from time away with no reply: a reminder three working days after
    // the day they gave, read since your latest email. An email you send on
    // or after that day starts the usual clock, whatever a later sort reads.
    if (
      away &&
      wait &&
      !after(outbound, f.wait_based_on) &&
      dayInNewYork(outbound) < wait
    ) {
      const due = businessDays(wait, 3);
      return {
        ...state(
          "waiting",
          due <= today ? "follow_up" : null,
          due,
          "Back from time away",
        ),
        back_on: wait,
      };
    }
    const elsewhere =
      after(f.replied_elsewhere_at, inbound) &&
      !after(f.followup_cycle_started_at, f.replied_elsewhere_at)
        ? 1
        : 0;
    const nudge = Math.max(0, f.human_outbound_count + elsewhere - 1),
      sent = dayInNewYork(outbound);
    if (nudge >= 3) {
      const quiet = businessDays(sent, 14),
        resurface = addDays(sent, quietDays);
      if (today >= quiet)
        return state(
          "gone_quiet",
          today >= resurface ? "follow_up" : null,
          resurface,
          "Check in after a quiet spell",
          nudge,
        );
      return state(
        "waiting",
        null,
        quiet,
        "Waiting after the third nudge",
        nudge,
      );
    }
    const due = businessDays(sent, rhythm[nudge] ?? 14);
    return state(
      "waiting",
      due <= today ? "follow_up" : "coming_up",
      due,
      `Follow-up ${nudge + 1} of 3`,
      nudge,
    );
  }
  return state("none", null, null, "No follow-up needed");
}
/** Upcoming shows the follow-ups due on its next day as cards. A meeting that
 * day stays one of its scheduled lines. */
export function isNextDayCard(
  row: { due_on?: string | null; reason: string },
  day: string,
): boolean {
  return row.due_on === day && row.reason !== "Meeting scheduled";
}
/** Whether the last finished sort still decides where the conversation goes.
 * A conversation waiting to be sorted again keeps that answer, so its card
 * moves only when a new answer replaces it. A reply the answer never saw
 * needs a fresh look, unless the answer already said the user owes a reply. */
export function sortHolds(f: SortFacts): boolean {
  if (f.ai_status === "done") return true;
  if (f.needs_reply == null || f.followup_needed == null) return false;
  return (
    !theyWroteLast(f) ||
    f.needs_reply ||
    !after(f.last_inbound_at, f.wait_based_on)
  );
}
/** Whether that answer has seen every message since, so its summary still
 * describes the conversation. */
export function sortIsCurrent(f: SortFacts): boolean {
  return (
    f.ai_status === "done" ||
    (sortHolds(f) &&
      !after(f.last_inbound_at, f.wait_based_on) &&
      !after(latestTouch(f), f.wait_based_on))
  );
}
type Touches = Pick<
  FollowupFacts,
  | "last_inbound_at"
  | "last_outbound_at"
  | "reply_confirmed_at"
  | "replied_elsewhere_at"
>;
export type SortFacts = Touches &
  Pick<
    FollowupFacts,
    "ai_status" | "needs_reply" | "followup_needed" | "wait_based_on"
  >;
/** The close reasons that hold when they write again (D36): No action
 * needed, and a conversation deleted while their word was last. */
export const FOR_GOOD_REASONS = ["no_action", "deleted"] as const;
/** The same reasons, for an SQL `IN (...)`. */
export const FOR_GOOD_SQL = FOR_GOOD_REASONS.map((r) => `'${r}'`).join(",");
export function closedForGood(
  f: Pick<FollowupFacts, "closed_at" | "closed_reason">,
): boolean {
  return (
    !!f.closed_at &&
    (FOR_GOOD_REASONS as readonly string[]).includes(f.closed_reason ?? "")
  );
}
/** The last word is theirs: the latest email a person wrote came from them. */
export function theyWroteLast(f: Touches): boolean {
  const inbound = f.last_inbound_at,
    outbound = latestTouch(f);
  return !!inbound && (!outbound || Date.parse(inbound) > Date.parse(outbound));
}
/** The day a conversation waits for, if that wait counts. Time away read off
 * the user's own auto-reply is the user's, so it counts for nothing. Theirs
 * counts once you've reached out to them: an auto-reply alone makes no card. */
export function countedWait(
  f: Touches &
    Pick<
      FollowupFacts,
      "wait_until" | "wait_reason" | "wait_from_own_auto_reply"
    >,
): string | null {
  if (f.wait_reason !== "out_of_office") return f.wait_until;
  return f.wait_from_own_auto_reply || !latestTouch(f) ? null : f.wait_until;
}
/** True when `when` is later than `than`, or `than` is unknown. */
function after(when?: string | null, than?: string | null): boolean {
  return !!when && (!than || Date.parse(when) > Date.parse(than));
}
/** The user's latest reach-out: a sent email, a reply confirmed from Motion,
 * or a reply made another way. */
export function latestTouch(
  f: Pick<
    FollowupFacts,
    "last_outbound_at" | "reply_confirmed_at" | "replied_elsewhere_at"
  >,
): string | null {
  return [f.last_outbound_at, f.reply_confirmed_at, f.replied_elsewhere_at]
    .filter((value): value is string => !!value && !Number.isNaN(Date.parse(value)))
    .reduce<string | null>(
      (latest, value) =>
        !latest || Date.parse(value) > Date.parse(latest) ? value : latest,
      null,
    );
}
