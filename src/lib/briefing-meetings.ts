import type { BriefingData } from "./briefing";

type BriefingEvent = BriefingData["calendar"]["events"][number];

// No g or y flag, so test() keeps no state between calls.
const HOLD_WORD = /\bholds?\b/i;

/**
 * Whether a calendar title marks a hold: "hold" or "holds" as a whole word, in
 * any case. Motion's own ("⏳ HOLD: Name", "⏳ IN PERSON HOLD: Name", "HOLD: Name")
 * and hand-typed ones ("Hold - Eastgate", "tentative hold") all read as holds.
 * A substring would not do: "Stakeholder sync", "Coffee with Holden",
 * "Household budget" and "Threshold review" are real meetings, and taking them
 * for holds dropped them off the day.
 */
export function isHoldTitle(title: string): boolean {
  return HOLD_WORD.test(title);
}

/**
 * What the briefing counts and announces as a meeting: a timed event that is
 * not a hold. All-day entries — the "Home" working-location marker, a
 * reminder — are on the calendar but are not meetings, and a hold is a
 * placeholder rather than a commitment.
 */
export function isBriefingMeeting(event: BriefingEvent): boolean {
  return !event.isHold && Boolean(event.startIso);
}

/**
 * The first meeting that has not started yet. Measured against `now` by
 * instant, because the first row of the day is usually an all-day marker or a
 * meeting that is already over. Events arrive in start order from Google.
 */
export function nextBriefingMeeting(
  events: BriefingEvent[],
  now: Date
): BriefingEvent | undefined {
  return events.find(
    (event) =>
      isBriefingMeeting(event) && Date.parse(event.startIso!) > now.getTime()
  );
}
