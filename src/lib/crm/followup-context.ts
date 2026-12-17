import { dayInNewYork } from "./dates";
import {
  latestTouch,
  sortIsCurrent,
  type Followup,
  type SortFacts,
} from "./followups";
import type { FollowupContext } from "./types";

/** Explain an existing decision; do not invent a commitment or run another model. */
export function followupContext(
  facts: SortFacts & {
    ai_summary: string | null;
  },
  followup: Followup,
  now = new Date(),
): FollowupContext {
  const inbound = facts.last_inbound_at
    ? Date.parse(facts.last_inbound_at)
    : NaN;
  // A reply made another way counts as reaching out, like a sent email.
  const touch = latestTouch(facts);
  const outbound = touch ? Date.parse(touch) : NaN;
  const latestInbound =
    Number.isFinite(inbound) &&
    (!Number.isFinite(outbound) || inbound > outbound);
  const latest = latestInbound ? inbound : outbound;
  let elapsed: string | null = null;
  if (Number.isFinite(latest) && latest <= now.getTime()) {
    // Compare calendar days, so DST and the server's time zone do not change the age.
    const days = Math.round(
      (Date.parse(dayInNewYork(now)) -
        Date.parse(dayInNewYork(new Date(latest)))) /
        86400000,
    );
    const age =
      days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
    elapsed =
      followup.state === "needs_review"
        ? `Last recorded message from ${latestInbound ? "them" : "you"} was ${age}.`
        : latestInbound
          ? `Their last message was ${age}.`
          : `You last reached out ${age}.`;
  }
  // The last sort's own words stand while nothing has arrived since it, even
  // when the conversation is waiting to be sorted again.
  const current = sortIsCurrent(facts);
  let why = followup.reason;
  if (followup.state === "needs_review") {
    why =
      "This conversation has not been checked for an outstanding action. Open it to review the latest exchange.";
  } else if (followup.state === "your_move") {
    why = current
      ? "Their latest message needs your response."
      : "Review their latest message to see whether it needs a response.";
  } else if (/^Follow-up [1-3] of 3$/.test(followup.reason)) {
    const ordinal = ["first", "second", "third"][followup.nudge_number];
    why =
      followup.bucket === "follow_up"
        ? `No newer human reply is recorded. Your ${ordinal} follow-up is due.`
        : `No newer human reply is recorded. Your ${ordinal} follow-up is coming up.`;
  } else if (followup.reason === "Time to resume contact") {
    why = "The planned date to reconnect has arrived.";
  } else if (followup.reason === "Back from time away") {
    why = "No reply is recorded since they came back from time away.";
  } else if (followup.state === "gone_quiet") {
    why =
      "This conversation went quiet after three follow-ups. It may be worth reconnecting.";
  }
  return {
    elapsed,
    // An older summary is never presented once newer mail is waiting to be sorted.
    summary:
      current && followup.state !== "needs_review"
        ? facts.ai_summary?.trim() || null
        : null,
    why,
  };
}
