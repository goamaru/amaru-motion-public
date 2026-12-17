import {
  addDays,
  CRM_ZONE,
  dayInNewYork,
  isDay,
  nextBusinessDay,
} from "@/lib/crm/dates";
import { isNextDayCard } from "@/lib/crm/followups";
import type { TodayPerson, TodayRow } from "@/lib/crm/types";
import {
  deriveRecipientFirstName,
  displayPersonName,
} from "@/lib/person-names";

// The words on a Today card, as plain functions of a row and a day. A day is
// a New York "YYYY-MM-DD", moved only with addDays and nextBusinessDay, never
// with local Date arithmetic. The card, the Upcoming list and the page
// heading all read from here, so each rule is said once and tested once.

// Built once, as in dates.ts: a Today load writes dozens of days. A bare day is
// read at noon UTC, so every zone keeps its date.
const WEEKDAY_AND_DAY = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const MONTH_AND_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const WEEKDAY_NAME = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  timeZone: "UTC",
});
const CLOCK = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: CRM_ZONE,
});
const HEADING = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: CRM_ZONE,
});

const atNoon = (day: string) => new Date(`${day}T12:00:00Z`);

/** Whole calendar days from one day to a later one. */
function daysBetween(from: string, to: string): number {
  // Both are UTC midnights, so daylight saving never changes the count.
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** The first letters of the first and last words of a name, for an avatar. */
export function initials(name: string): string {
  // "Varga, Aaron" reads "Aaron Varga". Whatever still follows a comma after
  // that is a suffix ("Aaron Varga, PhD"), and has no initial.
  const person =
    displayPersonName(name)
      .split(",")
      .find((part) => part.trim()) ?? "";
  const words = person.split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  // Array.from keeps a letter outside the basic plane in one piece.
  const letter = (word: string) => Array.from(word)[0];
  const last = words.length > 1 ? letter(words[words.length - 1]) : "";
  return (letter(words[0]) + last).toUpperCase();
}

/** What sentences call the person on a card. "Varga, Aaron" is Aaron, and an
 * organisation has no first name. A group has no one name either. */
export function soleFirstName(row: {
  people?: Array<Pick<TodayPerson, "name">>;
}): string | null {
  if (row.people?.length !== 1) return null;
  return deriveRecipientFirstName(row.people[0].name);
}

/** "Wed, Oct 21" for a calendar day. */
export function dayLabel(day: string): string {
  return WEEKDAY_AND_DAY.format(atNoon(day));
}

/** "Oct 13" for a calendar day or an instant, on New York's calendar. */
export function shortDay(value: string): string {
  // A bare day is already a date. As an instant it would be midnight UTC,
  // the evening before in New York.
  const day = isDay(value) ? value : dayInNewYork(value);
  return MONTH_AND_DAY.format(atNoon(day));
}

/** The small line on the right of a card's top row. */
export function cardWhen(
  row: TodayRow,
  today: string,
): { text: string; tone: "due" | "soon" | null } | null {
  if (row.kind === "person" || row.kind === "company") return null;
  if (row.bucket === "follow_up" || row.bucket === "coming_up") {
    // Meeting recaps are follow-ups, so they come through here too. The day
    // decides, not the bucket: a page left open past midnight reads right.
    const due = row.due_on;
    if (!due) return null;
    if (due === today) return { text: "Due today", tone: "due" };
    // Overdue says since when, so a late card never passes for today's.
    if (due < today) return { text: `Due ${shortDay(due)}`, tone: "due" };
    // Follow-ups fall on business days: from a Friday, Monday is next.
    if (due === nextBusinessDay(today))
      return { text: `Due ${nextDayName(today)}`, tone: "soon" };
    return { text: dayLabel(due), tone: null };
  }
  if (row.bucket === "your_move" || row.bucket === "needs_review") {
    const latest = row.last_message_at ?? row.activity_at;
    if (!latest) return null;
    // A browser clock a little behind the server's still says Today.
    const days = Math.max(0, daysBetween(dayInNewYork(latest), today));
    const age =
      days === 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
    return { text: age, tone: null };
  }
  return null;
}

const ORDINALS = ["First", "Second", "Third"];

/** One plain line on why a follow-up is on the card. A reply you owe, a
 * conversation not yet sorted, and people or companies have none. */
export function followupNote(row: TodayRow): string | null {
  if (
    row.bucket === "your_move" ||
    row.not_sorted ||
    row.kind === "person" ||
    row.kind === "company"
  )
    return null;
  const nudge = /^Follow-up ([1-3]) of 3$/.exec(row.reason);
  if (nudge) {
    const which = `${ORDINALS[Number(nudge[1]) - 1]} of three follow-ups.`;
    return row.replied_at
      ? `${which} No reply since ${shortDay(row.replied_at)}.`
      : which;
  }
  const date = row.due_on ? dayLabel(row.due_on) : null;
  switch (row.reason) {
    case "Check in after a quiet spell": {
      const quiet = "No reply after three follow-ups.";
      return row.replied_at
        ? `${quiet} The last went out ${shortDay(row.replied_at)}.`
        : quiet;
    }
    case "Time to resume contact":
      return "The date you planned to reconnect.";
    case "Reminder date you picked":
      return "The reminder date you picked.";
    case "Agreed follow-up date":
      return date && `You agreed to reconnect on ${date}.`;
    case "Away until this date":
      return date && `Away until ${date}.`;
    // Three working days after the day they gave, with no reply since.
    case "Back from time away":
      return row.back_on
        ? `Back since ${shortDay(row.back_on)}. No reply yet.`
        : null;
    case "Snoozed":
      return date && `Snoozed until ${date}.`;
    case "Follow-up scheduled":
      return date && `You planned to reconnect on ${date}.`;
    case "Suggested meeting recap": {
      if (!row.meeting) return null;
      const met = dayLabel(dayInNewYork(row.meeting.starts_at));
      return `You met on ${met}. Anything to follow up?`;
    }
    default:
      return null;
  }
}

/** What Upcoming calls its next day: "tomorrow", or the weekday's name when
 * tomorrow is a weekend ("Monday", from a Friday or a Saturday). */
export function nextDayName(today: string): string {
  const next = nextBusinessDay(today);
  return next === addDays(today, 1)
    ? "tomorrow"
    : WEEKDAY_NAME.format(atNoon(next));
}

/** Upcoming's rows. Its next day is the next business day, since follow-ups
 * fall on business days (Monday, from a Friday): that day's follow-ups become
 * cards and the rest stay lines, in the order given. A meeting that day is
 * still a line, and so is a date before it, like a snooze landing on a
 * Saturday. */
export function splitUpcoming(
  rows: TodayRow[],
  today: string,
): { day: string; tomorrow: TodayRow[]; scheduled: TodayRow[] } {
  const day = nextBusinessDay(today);
  const tomorrow: TodayRow[] = [];
  const scheduled: TodayRow[] = [];
  for (const row of rows) {
    if (isNextDayCard(row, day)) tomorrow.push(row);
    else scheduled.push(row);
  }
  return { day, tomorrow, scheduled };
}

/** What an Upcoming line says about a row, and whether it is a meeting. */
export function scheduledLine(row: TodayRow): {
  text: string;
  meeting: boolean;
} {
  if (row.reason === "Meeting scheduled")
    return { text: row.title, meeting: true };
  const who = soleFirstName(row);
  const unless = who ? `if ${who} doesn't answer` : "if no one answers";
  let text: string;
  switch (row.reason) {
    case "Follow-up 1 of 3":
      text = `Reminder ${unless}`;
      break;
    case "Follow-up 2 of 3":
      text = `Second follow-up ${unless}`;
      break;
    case "Follow-up 3 of 3":
      text = `Third follow-up ${unless}`;
      break;
    case "Agreed follow-up date":
      text = "Follow up, the date you agreed";
      break;
    case "Snoozed":
      text = "Snoozed until this date";
      break;
    case "Follow-up scheduled":
      text = "Follow up, the date you planned";
      break;
    case "Suggested meeting recap":
      text = `Meeting recap: ${row.title}`;
      break;
    default:
      // "Away until this date" already reads as it should.
      text = row.reason;
  }
  // A conversation says what it is about. A recap already has.
  return {
    text: row.kind === "conversation" ? `${text} · ${row.title}` : text,
    meeting: false,
  };
}

/** "10:30 AM": when an upcoming meeting starts, on New York's clock. */
export function meetingTime(startsAt: string): string {
  return CLOCK.format(new Date(startsAt));
}

/** How many conversations an upcoming meeting holds until then: each one's
 * own reminder comes back after it. */
export function waitingLine(count: number | undefined): string | null {
  if (!count) return null;
  return count === 1
    ? "1 conversation waits until then"
    : `${count} conversations wait until then`;
}

/** Who an upcoming meeting's line names: three people, and how many more. */
export function meetingPeople(people: TodayPerson[] | undefined): {
  shown: TodayPerson[];
  more: number;
} {
  const all = people ?? [];
  return { shown: all.slice(0, 3), more: Math.max(0, all.length - 3) };
}

/** "Thursday, October 22": the page heading's date, in New York. */
export function headingDate(now: Date = new Date()): string {
  return HEADING.format(now);
}

/** How long ago Gmail was read, and whether that is recent enough to trust. */
export function syncedLabel(
  at: string,
  now: Date = new Date(),
): { text: string; fresh: boolean } {
  // A sync a little ahead of this clock comes out negative: just now.
  const minutes = (now.getTime() - Date.parse(at)) / 60_000;
  const fresh = minutes < 30;
  if (minutes < 1) return { text: "Synced just now", fresh };
  if (minutes < 60)
    return { text: `Synced ${Math.floor(minutes)} min ago`, fresh };
  if (minutes < 24 * 60)
    return { text: `Synced ${Math.floor(minutes / 60)} hr ago`, fresh };
  return { text: `Synced ${shortDay(at)}`, fresh };
}
