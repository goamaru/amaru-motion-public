import type { BriefingData, HomeFollowUp } from "@/lib/briefing";
import type { DueReason } from "@/lib/crm/obligations";
import type { CardActionRow } from "@/lib/crm/types";
import { isValidDateInput, toDateInputValue } from "@/lib/date-utils";
import { attendeeLine } from "@/lib/home/day-schedule";
import { deriveRecipientFirstName, displayPersonName } from "@/lib/person-names";
import { zonedDateParts } from "@/lib/time-zones";

/** Where a card's button goes: the exact email, person, hold or task when there is one, else the CRM. */
export type AttentionTarget =
  | { type: "thread"; threadId: string }
  | { type: "person"; id: string }
  | { type: "hold"; id: string }
  | { type: "task"; id: string }
  | { type: "crm" };

/** The kinds of card, in the order the list draws them. */
export type AttentionGroup = "requests" | "holds" | "tasks" | "reminders" | "follow_ups";

/** Cards drawn per group before its "Show more". Holds have no cap. */
export const GROUP_SHOWN: Record<AttentionGroup, number> = {
  requests: 5,
  holds: Infinity,
  tasks: 5,
  reminders: 3,
  follow_ups: 1,
};

/**
 * A card under "Needs your attention". `why` says in a sentence why it is there (null for a hold or
 * task, whose label and chip already do) and `chip` is its when-or-how-long tag, null when there is
 * nothing to say.
 */
export interface AttentionItem {
  key: string;
  kind: "reply" | "hold" | "task" | "follow_up";
  group: AttentionGroup;
  label: string;
  title: string;
  detail: string | null;
  why: string | null;
  chip: { text: string; tone: "urgent" | "due" | "neutral" } | null;
  target: AttentionTarget;
  person: { id: string; name: string } | null;
  /** What Mark done and Undo need; task cards only. */
  task: { id: string; status: string } | null;
  /**
   * What the CRM's buttons read of the conversation or meeting recap, so a press on the card does what it does on
   * Today's card (useCardActions); CRM cards only.
   */
  actions: CardActionRow | null;
  /**
   * The email Reply answers on the card, as Today's reply box reads it: the Gmail thread, when its newest message came
   * and when you last wrote (null when unknown), and everyone it is with. CRM cards with an email thread only.
   */
  email: {
    threadId: string;
    lastMessageAt: string | null;
    repliedAt: string | null;
    people: Array<{ id: string; name: string }>;
  } | null;
}

/** A row under "Waiting and later": something not for today. `when` is null when it has no date. */
export interface LaterItem {
  key: string;
  title: string;
  when: string | null;
  target: AttentionTarget;
}

type Chip = NonNullable<AttentionItem["chip"]>;
type Hold = BriefingData["holds"]["items"][number];
type Task = BriefingData["tasks"]["items"][number];
/** What one kind of item adds to each list. */
type Section = { cards: AttentionItem[]; later: LaterItem[] };

const DAY_MS = 86_400_000;
/** Where an unset time or day sorts: after every real one. */
const LAST = Number.MAX_SAFE_INTEGER;

const pad2 = (n: number) => String(n).padStart(2, "0");
const dayCount = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** The moment `iso` names; null when it is missing or unreadable, so one bad value can't take the list down. */
function instant(iso: string | null): Date | null {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** "YYYY-MM-DD" for the day `at` falls on in `timeZone`. */
function zonedKey(at: Date, timeZone: string): string {
  const { year, month, day } = zonedDateParts(at, timeZone);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Whole days since 1970 for a "YYYY-MM-DD" key, so subtracting two never meets a clock change. */
const dayNumber = (key: string) => Date.parse(`${key}T00:00:00Z`) / DAY_MS;

/** Calendar days from one date key to another: positive when `to` is later. */
const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);

const DATE_LABEL = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

/** "Mon, Oct 26" for a "YYYY-MM-DD" key. */
const dateLabel = (key: string) => DATE_LABEL.format(new Date(`${key}T00:00:00Z`));

/**
 * "8:00 AM" as read in `timeZone`. Built from the hour and minute because Intl's own
 * text puts a narrow no-break space before AM/PM in some engines.
 */
function clock(at: Date, timeZone: string): string {
  const { hour, minute } = zonedDateParts(at, timeZone);
  return `${hour % 12 || 12}:${pad2(minute)} ${hour < 12 ? "AM" : "PM"}`;
}

/**
 * KITT saves "due Oct 22" as midnight UTC. That is a date, not a moment, so it keeps
 * its UTC date in every zone instead of slipping back to the evening before in the Americas.
 */
const isDateOnly = (at: Date) => at.getTime() % DAY_MS === 0;

function dayOf(at: Date, timeZone: string): string {
  return isDateOnly(at) ? at.toISOString().slice(0, 10) : zonedKey(at, timeZone);
}

/**
 * The "YYYY-MM-DD" a task deadline falls on. A deadline at midnight UTC is a plain date
 * and keeps its UTC date; any other moment is the day it falls on in `timeZone`.
 */
export function deadlineKey(iso: string, timeZone: string): string {
  return dayOf(new Date(iso), timeZone);
}

const holdTitle = (hold: Hold) => `Hold for ${hold.prospectName}`;

/**
 * The chip for a hold due within a day of `now`: a time if it runs out today, else tomorrow's.
 * Today is the clock's, not the briefing's, so a hold due this morning never reads as
 * tomorrow's when the briefing has been open since last night.
 */
function holdChip(expires: Date, now: Date, timeZone: string): Chip {
  if (expires.getTime() <= now.getTime()) return { text: "Past its expiry time", tone: "urgent" };
  const time = clock(expires, timeZone);
  return zonedKey(expires, timeZone) === zonedKey(now, timeZone)
    ? { text: `Expires at ${time}`, tone: "urgent" }
    : { text: `Expires tomorrow at ${time}`, tone: "due" };
}

/** Pending holds, soonest expiry first. One expiring within a day of `now`, or already gone, needs attention. */
function holdSection(holds: Hold[], now: Date, timeZone: string): Section {
  const section: Section = { cards: [], later: [] };
  const soon = now.getTime() + DAY_MS;
  const pending = holds
    .filter((hold) => hold.status === "pending")
    .map((hold) => ({ hold, expires: instant(hold.expiresAt) }))
    .sort((a, b) => (a.expires?.getTime() ?? LAST) - (b.expires?.getTime() ?? LAST));

  for (const { hold, expires } of pending) {
    if (expires && expires.getTime() <= soon) {
      section.cards.push({
        key: `hold-${hold.id}`,
        kind: "hold",
        group: "holds",
        label: "Scheduling hold",
        title: holdTitle(hold),
        detail: "Confirm the time or release it.",
        why: null,
        chip: holdChip(expires, now, timeZone),
        target: { type: "hold", id: hold.id },
        person: null,
        task: null,
        actions: null,
        email: null,
      });
    } else {
      section.later.push({
        key: `hold-${hold.id}`,
        title: holdTitle(hold),
        when: expires ? `Expires ${dateLabel(zonedKey(expires, timeZone))}` : null,
        target: { type: "hold", id: hold.id },
      });
    }
  }
  return section;
}

/** Overdue by whole calendar days, else due today: at the time it names, or just "today" for a plain date. */
function taskChip(at: Date, day: string, todayKey: string, timeZone: string): Chip {
  const late = daysBetween(day, todayKey);
  if (late > 0) return { text: `Overdue · ${dayCount(late)}`, tone: "urgent" };
  return { text: isDateOnly(at) ? "Due today" : `Due at ${clock(at, timeZone)}`, tone: "due" };
}

/** Tasks by day, oldest first and the undated last. Due today or earlier needs attention; the rest can wait. */
function taskSection(tasks: Task[], todayKey: string, timeZone: string): Section {
  const section: Section = { cards: [], later: [] };
  const dated = tasks
    .map((task) => {
      const at = instant(task.deadline);
      return { task, due: at && { at, day: dayOf(at, timeZone) } };
    })
    .sort((a, b) => (a.due ? dayNumber(a.due.day) : LAST) - (b.due ? dayNumber(b.due.day) : LAST));

  for (const { task, due } of dated) {
    if (due && due.day <= todayKey) {
      section.cards.push({
        key: `task-${task.id}`,
        kind: "task",
        group: "tasks",
        label: "Task",
        title: task.title,
        detail: task.estimatedMinutes ? `${task.estimatedMinutes} min` : null,
        why: null,
        chip: taskChip(due.at, due.day, todayKey, timeZone),
        target: { type: "task", id: task.id },
        person: null,
        task: { id: task.id, status: task.status },
        actions: null,
        email: null,
      });
    } else {
      section.later.push({
        key: `task-${task.id}`,
        title: task.title,
        when: due ? `Due ${dateLabel(due.day)}` : null,
        target: { type: "task", id: task.id },
      });
    }
  }
  return section;
}

/** The "YYYY-MM-DD" a stored day reads as; null when it is missing or unreadable, so one bad value can't take the list down. */
const readDay = (value: string | null) => (isValidDateInput(value) ? toDateInputValue(value) : null);

/** A past day as it follows a verb: "today", "yesterday", else "on Mon, Oct 19". */
function dayPhrase(day: string, todayKey: string): string {
  const ago = daysBetween(day, todayKey);
  if (ago === 0) return "today";
  return ago === 1 ? "yesterday" : `on ${dateLabel(day)}`;
}

/**
 * Someone waiting on you shows how long once their reply is late, counted from the date it was due.
 * An email Motion hasn't sorted says so. Anything else shows what came due: late, today or a day to
 * come, and nothing when the day can't be read.
 */
function crmChip(row: HomeFollowUp, todayKey: string): Chip | null {
  if (row.dueReason === "unsorted") return { text: "Not sorted yet", tone: "neutral" };
  const request = row.dueReason === "request";
  const due = readDay(request ? row.due_on : row.cameDueOn);
  const late = due ? daysBetween(due, todayKey) : 0;

  if (request) {
    return { text: late > 0 ? `Waiting on you · ${dayCount(late)}` : "Waiting on you", tone: "due" };
  }
  if (!due) return null;
  if (late > 0) return { text: `Overdue · ${dayCount(late)}`, tone: "urgent" };
  return late === 0 ? { text: "Due today", tone: "due" } : { text: `Due ${dateLabel(due)}`, tone: "neutral" };
}

/**
 * The sentence under a CRM card that says why it is there. It is built from what Motion stored
 * (the reason, the days, the row's own words) and nothing else, so it is null when the day it needs is missing.
 */
function crmWhy(row: HomeFollowUp, todayKey: string): string | null {
  const when = (day: string | null) => {
    const key = readDay(day);
    return key && dayPhrase(key, todayKey);
  };
  const wrote = when(row.wroteOn);
  const due = when(row.cameDueOn);
  const youWrote = when(row.youWroteOn);
  const reason = row.reason.trim();

  switch (row.dueReason) {
    case "request":
      return wrote && `They wrote ${wrote}.`;
    case "unsorted":
      return wrote && `New email ${wrote}. Motion hasn't checked yet whether it needs a reply.`;
    case "reminder":
      return due && `You asked to be reminded ${due}.`;
    case "planned":
      return due && `Planned to reconnect ${due}.`;
    case "nudge": {
      // Without the day you wrote, the row's own reason is all there is to say.
      const sentences = [youWrote && `No reply since you wrote ${youWrote}.`, reason && `${reason}.`].filter(Boolean);
      return sentences.length ? sentences.join(" ") : null;
    }
  }
}

/** The group each reason lands in: who is waiting on you, your own reminders and dates, then follow-ups. */
const GROUP_OF: Record<DueReason, AttentionGroup> = {
  request: "requests",
  unsorted: "requests",
  reminder: "reminders",
  planned: "reminders",
  nudge: "follow_ups",
};

/** What a card is and how its title starts, by the list its row came from. An email not yet sorted is a reply card too. */
const BY_BUCKET: Record<HomeFollowUp["bucket"], { kind: AttentionItem["kind"]; title: string }> = {
  your_move: { kind: "reply", title: "Reply to" },
  needs_review: { kind: "reply", title: "New email from" },
  follow_up: { kind: "follow_up", title: "Follow up with" },
};

/**
 * Whether Home knows the row's list and reason. A page open across a deploy can be handed rows from a newer server:
 * one it doesn't know is skipped, where looking it up would throw and take Home down, or draw a card with no group.
 */
const known = (row: HomeFollowUp) => Object.hasOwn(BY_BUCKET, row.bucket) && Object.hasOwn(GROUP_OF, row.dueReason);

/** The exact email when the row has one, else the first person's record, else the CRM's list. */
function crmTarget(row: HomeFollowUp): AttentionTarget {
  if (row.threadId) return { type: "thread", threadId: row.threadId };
  const [person] = row.people;
  return person ? { type: "person", id: person.id } : { type: "crm" };
}

/** What Reply needs of a row with an email thread; null without one. A server from before Home could reply sends no moments. */
function crmEmail(row: HomeFollowUp): AttentionItem["email"] {
  if (!row.threadId) return null;
  return { threadId: row.threadId, lastMessageAt: row.lastMessageAt ?? null, repliedAt: row.repliedAt ?? null, people: row.people };
}

/**
 * What the CRM's buttons read of a row, as Today's card reads its own. Only whether each side has written matters to
 * them, so the days stand in for the moments. A server from before Home had the buttons sends less: a row with an
 * email thread is still an email, and an email not yet sorted still says so by its reason.
 */
function crmActions(row: HomeFollowUp): CardActionRow {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    channel: row.channel ?? (row.threadId ? "email" : undefined),
    external_id: row.threadId ?? undefined,
    bucket: row.bucket,
    not_sorted: row.notSorted ?? row.dueReason === "unsorted",
    last_inbound_at: row.wroteOn,
    replied_at: row.repliedAt ?? row.youWroteOn,
    reminder_if_replied: row.reminderIfReplied ?? null,
    deal_id: row.dealId ?? null,
    people: row.people,
  };
}

/** A CRM row as a card: who and why, a button that opens the exact email, person or CRM list, and Reply when it is an email. */
function crmCard(row: HomeFollowUp, todayKey: string): AttentionItem {
  const [person] = row.people;
  const names = row.people.map((p) => displayPersonName(p.name)).filter(Boolean);
  // Greet a person by first name ("Ortega, Lena" is Lena); an organization by its whole name.
  const greet = person ? deriveRecipientFirstName(person.name) ?? displayPersonName(person.name) : "";
  const { kind, title } = BY_BUCKET[row.bucket];
  return {
    key: `crm-${row.id}`,
    kind,
    group: GROUP_OF[row.dueReason],
    label: [attendeeLine(names), row.title].filter(Boolean).join(" · "),
    title: `${title} ${greet || row.title}`,
    // Only an email's summary. The reason is in `why`, so it isn't said twice.
    detail: row.summary || null,
    why: crmWhy(row, todayKey),
    chip: crmChip(row, todayKey),
    target: crmTarget(row),
    person: person ? { id: person.id, name: displayPersonName(person.name) } : null,
    task: null,
    actions: crmActions(row),
    email: crmEmail(row),
  };
}

/**
 * The briefing as Home's two lists.
 *
 * "Needs your attention" runs in groups: CRM replies and unsorted email, scheduling holds (soonest
 * expiry first), tasks (oldest due first), CRM reminders and planned dates, then follow-ups. CRM items
 * keep the briefing's order inside their group, and tasks due the same day keep theirs. Every current
 * item is here; how many of a group are drawn is the list's job (`GROUP_SHOWN`). "Waiting and later" is
 * what isn't for today: holds, then tasks, soonest first and the undated last.
 *
 * `now` decides which holds are close and what their chips say; the briefing's `todayKey`
 * decides what is due. A source that failed adds nothing; the screen says so from `data.failed`.
 */
export function buildAttention(data: BriefingData, now: Date): { items: AttentionItem[]; later: LaterItem[] } {
  const { timeZone, todayKey } = data;
  const crm = (data.followUps?.items ?? []).filter(known).map((row) => crmCard(row, todayKey));
  const crmIn = (group: AttentionGroup) => crm.filter((card) => card.group === group);
  const holds = holdSection(data.holds.items, now, timeZone);
  const tasks = taskSection(data.tasks.items, todayKey, timeZone);

  return {
    items: [...crmIn("requests"), ...holds.cards, ...tasks.cards, ...crmIn("reminders"), ...crmIn("follow_ups")],
    later: [...holds.later, ...tasks.later],
  };
}

/**
 * The one place a target becomes a call, so a card and a row of Waiting and later can't open the same
 * target two ways. A new kind of target has no case here yet, and the `never` below makes that a compile error.
 */
export function openTarget(
  target: AttentionTarget,
  open: {
    thread(threadId: string): void;
    person(id: string): void;
    hold(id: string): void;
    task(id: string): void;
    crm(): void;
  },
): void {
  switch (target.type) {
    case "thread":
      return open.thread(target.threadId);
    case "person":
      return open.person(target.id);
    case "hold":
      return open.hold(target.id);
    case "task":
      return open.task(target.id);
    case "crm":
      return open.crm();
    default: {
      const unhandled: never = target;
      throw new Error(`No way to open ${JSON.stringify(unhandled)}`);
    }
  }
}
