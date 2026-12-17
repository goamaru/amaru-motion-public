import { addDays, dayInNewYork } from "./dates";
import { countedWait, type Followup, type FollowupFacts } from "./followups";
import type { TodayRow } from "./types";

/** Why an open item is due. */
export type DueReason =
  /** They wrote and are waiting on you. */
  | "request"
  /** Their email isn't sorted yet, so Motion hasn't checked whether it needs a reply. */
  | "unsorted"
  /** A reminder date you picked has come. */
  | "reminder"
  /** A date you planned, or they asked you to wait for, has come. */
  | "planned"
  /** A follow-up is due: they haven't replied to you, or a meeting recap is. */
  | "nudge";

/** How far back "current" reaches. Older items stay in the CRM; Home counts them. */
export const CURRENT_DAYS = 14;

export interface DueStanding {
  due_reason: DueReason;
  /** The New York day it came due. */
  came_due_on: string;
}

// followups.ts words these reasons, and followup-context.ts reads "Time to
// resume contact" the same way, so they are the API. Renaming one there fails
// obligations.test.ts.
const REMINDER_PICKED = "Reminder date you picked";
const RESUME_CONTACT = "Time to resume contact";
const NOT_CONFIRMED = "Response needed has not been confirmed";

/** Why a conversation is due and the day it came due, read off the answer
 * deriveFollowup already gave. Null when it isn't due: coming up, closed,
 * none, or Needs review where you wrote last. */
export function conversationStanding(
  facts: Pick<
    FollowupFacts,
    | "last_inbound_at"
    | "last_outbound_at"
    | "reply_confirmed_at"
    | "replied_elsewhere_at"
    | "snoozed_until"
    | "snoozed_at"
    | "wait_until"
    | "wait_reason"
    | "wait_from_own_auto_reply"
    | "wait_based_on"
  >,
  followup: Pick<Followup, "state" | "bucket" | "due_on" | "reason">,
  today: string,
): DueStanding | null {
  const { bucket, due_on, reason } = followup;
  const inbound = facts.last_inbound_at;
  if (bucket === "your_move" && inbound) {
    // A snooze or wait set since they wrote brings it back when it ends. The
    // later one wins; on the same day, your own snooze. Your own time away
    // is no wait.
    const snooze = endedSince(
      facts.snoozed_until,
      facts.snoozed_at,
      inbound,
      today,
    );
    const wait = endedSince(
      countedWait(facts),
      facts.wait_based_on,
      inbound,
      today,
    );
    if (snooze && (!wait || snooze >= wait))
      return { due_reason: "reminder", came_due_on: snooze };
    if (wait) return { due_reason: "planned", came_due_on: wait };
    return { due_reason: "request", came_due_on: dayInNewYork(inbound) };
  }
  if (bucket === "follow_up" && due_on) {
    // A snooze that ran past the date is what held it back: it came due when
    // the snooze ended.
    const snooze = facts.snoozed_until;
    if (snooze && snooze > due_on && snooze <= today)
      return { due_reason: "reminder", came_due_on: snooze };
    const due_reason: DueReason =
      reason === REMINDER_PICKED
        ? "reminder"
        : reason === RESUME_CONTACT
          ? "planned"
          : "nudge";
    return { due_reason, came_due_on: due_on };
  }
  // Needs review where you wrote last has another reason, so it falls through.
  if (followup.state === "needs_review" && reason === NOT_CONFIRMED && inbound)
    return { due_reason: "unsorted", came_due_on: dayInNewYork(inbound) };
  return null;
}

/** The day a snooze or wait ended, if that was on or before today and it was
 * set after they wrote. A newer email breaks a snooze or wait. */
function endedSince(
  until: string | null,
  setAt: string | null | undefined,
  wrote: string,
  today: string,
): string | null {
  if (!until || until > today || !setAt) return null;
  return Date.parse(setAt) >= Date.parse(wrote) ? until : null;
}

/** Worked out once per call, not once per row: a sort over thousands of rows
 * would otherwise add 14 days thousands of times. */
function currentTest(today: string) {
  const since = addDays(today, -CURRENT_DAYS);
  return (row: Pick<TodayRow, "came_due_on">) =>
    !!row.came_due_on && row.came_due_on >= since;
}

/** Came due within the last CURRENT_DAYS days (two weeks). A row with no
 * standing never is. */
export function isCurrent(
  row: Pick<TodayRow, "came_due_on">,
  today: string,
): boolean {
  return currentTest(today)(row);
}

/** Home's order of reasons among the current rows. */
const REASON_ORDER: DueReason[] = [
  "request",
  "unsorted",
  "reminder",
  "planned",
  "nudge",
];
// A current row always has a reason; the default only keeps a bare one last.
const reasonRank = (row: TodayRow) =>
  REASON_ORDER.indexOf(row.due_reason ?? "nudge");
// ISO days and times order correctly as text.
const compareText = (a?: string | null, b?: string | null) =>
  (a ?? "").localeCompare(b ?? "");

/** One order for what comes first, shared by Home, the record header and the
 * records list. A row sits in the first tier that takes it. Title, then id,
 * settles a tie. */
export function compareObligations(
  today: string,
): (a: TodayRow, b: TodayRow) => number {
  const current = currentTest(today);
  const tiers: Array<{
    has: (row: TodayRow) => boolean;
    order: (a: TodayRow, b: TodayRow) => number;
  }> = [
    {
      // Current: by reason, then whoever has waited longest.
      has: current,
      order: (a, b) =>
        reasonRank(a) - reasonRank(b) ||
        compareText(a.came_due_on, b.came_due_on),
    },
    {
      // Older, with a standing: the latest first.
      has: (row) => !!row.came_due_on,
      order: (a, b) => compareText(b.came_due_on, a.came_due_on),
    },
    {
      // Coming up: soonest first.
      has: (row) => row.bucket === "coming_up",
      order: (a, b) => compareText(a.due_on ?? "9999", b.due_on ?? "9999"),
    },
    {
      // Other Needs review: newest first, as Today lists them.
      has: (row) => row.bucket === "needs_review",
      order: (a, b) => compareText(b.activity_at, a.activity_at),
    },
    // The rest: title and id only.
    { has: () => true, order: () => 0 },
  ];
  const tierOf = (row: TodayRow) => tiers.findIndex((tier) => tier.has(row));
  return (a, b) => {
    const tier = tierOf(a);
    return (
      tier - tierOf(b) ||
      tiers[tier].order(a, b) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id)
    );
  };
}

const BUCKET_RANK = { your_move: 0, follow_up: 1, coming_up: 2, needs_review: 3 };
// "Not contacted yet" has no bucket and comes after every list that has one.
const bucketRank = (row: TodayRow) =>
  row.bucket ? BUCKET_RANK[row.bucket] : BUCKET_RANK.needs_review + 1;
const PRIORITY_ORDER = ["top10", "high", "medium", "explore", null];
const priorityRank = (row: TodayRow) =>
  PRIORITY_ORDER.indexOf(row.priority ?? null);

/** The order of Today's rows, list by list: Replies, Due today, Upcoming,
 * review, then Not contacted yet. Replies and Due today lead as Home does
 * (D37): the last two weeks first, whoever has waited longest, then the older
 * ones from the latest back. By due date alone, Replies opened on its
 * stalest email. */
export function compareTodayRows(
  today: string,
): (a: TodayRow, b: TodayRow) => number {
  const byStanding = compareObligations(today);
  return (a, b) =>
    bucketRank(a) - bucketRank(b) ||
    (a.bucket === "your_move" || a.bucket === "follow_up"
      ? byStanding(a, b)
      : // Needs review lists the newest first.
        compareText(b.activity_at, a.activity_at) ||
        (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999") ||
        (a.bucket === null ? priorityRank(a) - priorityRank(b) : 0) ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id));
}

/** Home's pick from every Today row: the current ones in order, and how many
 * older replies and follow-ups stay in the CRM. An older unsorted email isn't
 * a reminder, so it isn't counted. */
export function selectHomeFollowUps(
  rows: TodayRow[],
  today: string,
): { current: TodayRow[]; older: number } {
  const current = currentTest(today);
  return {
    current: rows.filter(current).sort(compareObligations(today)),
    older: rows.filter(
      (row) =>
        row.came_due_on &&
        !current(row) &&
        (row.bucket === "your_move" || row.bucket === "follow_up"),
    ).length,
  };
}
