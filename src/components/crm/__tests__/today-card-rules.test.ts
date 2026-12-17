import { afterEach, describe, expect, it, vi } from "vitest";
import type { TodayPerson, TodayRow } from "@/lib/crm/types";
import {
  cardWhen,
  dayLabel,
  followupNote,
  headingDate,
  initials,
  meetingPeople,
  meetingTime,
  nextDayName,
  scheduledLine,
  shortDay,
  soleFirstName,
  splitUpcoming,
  syncedLabel,
  waitingLine,
} from "../today-card";

// Every test names its own moment: Thursday, Oct 22, 2026, 11:00 in New York
// (EDT, so 15:00 UTC). Nothing here reads the real clock.
const TODAY = "2026-10-22";
const NOW = new Date("2026-10-22T15:00:00.000Z");
// The weekend after it, where Upcoming's next day is Monday, not tomorrow.
const FRIDAY = "2026-10-23";
const SATURDAY = "2026-10-24";
const SUNDAY = "2026-10-25";

const dana: TodayPerson = {
  id: "p-dana",
  name: "Dana Reyes",
  company: { id: "c-lab", name: "BrightLab" },
};
const sam: TodayPerson = { id: "p-sam", name: "Sam Okafor", company: null };

/** A follow-up conversation row; each test overrides what it is about. */
function row(over: Partial<TodayRow> = {}): TodayRow {
  return {
    id: "r-1",
    kind: "conversation",
    title: "Pricing for the toolkit pilot",
    state: "waiting",
    bucket: "follow_up",
    due_on: TODAY,
    nudge_number: 0,
    reason: "Follow-up 1 of 3",
    people: [dana],
    ...over,
  };
}
const upcoming = (over: Partial<TodayRow> = {}) =>
  row({ state: "scheduled", bucket: "coming_up", ...over });
const yourMove = (over: Partial<TodayRow> = {}) =>
  row({
    state: "your_move",
    bucket: "your_move",
    reason: "A human reply needs your response",
    ...over,
  });
const recap = (over: Partial<TodayRow> = {}) =>
  row({
    kind: "meeting",
    title: "Toolkit intro call",
    reason: "Suggested meeting recap",
    meeting: {
      starts_at: "2026-10-12T14:00:00.000Z",
      ends_at: "2026-10-12T15:00:00.000Z",
    },
    ...over,
  });

afterEach(() => vi.useRealTimers());

describe("initials", () => {
  it("takes the first letters of the first and last words, in capitals", () => {
    expect(initials("Dana Reyes")).toBe("DR");
    expect(initials("Cher")).toBe("C");
    expect(initials("")).toBe("?");
  });

  it("skips middle names, stray spaces and lower case", () => {
    expect(initials("  mary  jane   watson ")).toBe("MW");
    expect(initials("   ")).toBe("?");
  });

  it("reads Last, First as First Last, and gives a suffix no initial", () => {
    expect(initials("Varga, Aaron")).toBe("AV");
    expect(initials("Aaron Varga, PhD")).toBe("AV");
    expect(initials("Aaron Varga, Jr.")).toBe("AV");
    expect(initials("Lena Ortega, PhD, MBA")).toBe("LO");
    expect(initials(", Aaron")).toBe("A");
  });

  it("keeps a letter outside the basic plane in one piece", () => {
    // Deseret small letters take two UTF-16 units each; their capitals are
    // U+10400 and U+10413.
    expect(initials("\u{10428}bby \u{1043B}ee")).toBe("\u{10400}\u{10413}");
  });
});

describe("soleFirstName", () => {
  it("is the first word of the only person's name, null for none or several", () => {
    expect(soleFirstName(row({ people: [dana] }))).toBe("Dana");
    expect(soleFirstName(row({ people: [] }))).toBeNull();
    expect(soleFirstName(row({ people: undefined }))).toBeNull();
    expect(soleFirstName(row({ people: [dana, sam] }))).toBeNull();
  });

  it("ignores spaces around the name, and a name with no words", () => {
    const padded = { id: "p", name: "  Dana   Reyes " };
    expect(soleFirstName(row({ people: [padded] }))).toBe("Dana");
    expect(soleFirstName(row({ people: [{ id: "p", name: " " }] }))).toBeNull();
  });

  it("reads Last, First, a suffix after a comma, and an honorific", () => {
    const first = (name: string) =>
      soleFirstName(row({ people: [{ id: "p", name }] }));
    expect(first("Varga, Aaron")).toBe("Aaron");
    expect(first("Aaron Varga, PhD")).toBe("Aaron");
    expect(first("Dr Aaron Varga")).toBe("Aaron");
  });

  it("has no first name for an organisation", () => {
    const edc = { id: "p-edc", name: "Valley EDC" };
    expect(soleFirstName(row({ people: [edc] }))).toBeNull();
  });
});

describe("dayLabel", () => {
  it("writes a calendar day as weekday, month and date", () => {
    expect(dayLabel("2026-10-21")).toBe("Wed, Oct 21");
    expect(dayLabel("2026-01-05")).toBe("Mon, Jan 5");
  });
});

describe("shortDay", () => {
  it("writes a day as month and date, whatever the time zone", () => {
    expect(shortDay("2026-10-13")).toBe("Oct 13");
    expect(shortDay("2026-01-05")).toBe("Jan 5");
  });

  it("writes an instant on New York's calendar, not UTC's", () => {
    expect(shortDay("2026-10-13T14:00:00.000Z")).toBe("Oct 13");
    // 22:30 on Oct 13 in New York is already Oct 14 in UTC...
    expect(shortDay("2026-10-14T02:30:00.000Z")).toBe("Oct 13");
    // ...and 21:00 on Oct 12 in New York is already Oct 13.
    expect(shortDay("2026-10-13T01:00:00.000Z")).toBe("Oct 12");
  });
});

describe("cardWhen", () => {
  it("says a follow-up is due today, or by its date once overdue", () => {
    expect(cardWhen(row({ due_on: TODAY }), TODAY)).toEqual({
      text: "Due today",
      tone: "due",
    });
    expect(cardWhen(row({ due_on: "2026-10-15" }), TODAY)).toEqual({
      text: "Due Oct 15",
      tone: "due",
    });
  });

  it("calls an overdue follow-up by its date, not today", () => {
    expect(cardWhen(row({ due_on: "2026-10-20" }), TODAY)).toEqual({
      text: "Due Oct 20",
      tone: "due",
    });
  });

  it("says tomorrow's upcoming row soon, and a later one by its date", () => {
    expect(cardWhen(upcoming({ due_on: "2026-10-23" }), TODAY)).toEqual({
      text: "Due tomorrow",
      tone: "soon",
    });
    expect(cardWhen(upcoming({ due_on: "2026-10-27" }), TODAY)).toEqual({
      text: "Tue, Oct 27",
      tone: null,
    });
  });

  it("names the next business day when tomorrow is a weekend", () => {
    const monday = upcoming({ due_on: "2026-10-26" });
    expect(cardWhen(monday, FRIDAY)).toEqual({
      text: "Due Monday",
      tone: "soon",
    });
    expect(cardWhen(monday, SATURDAY)).toEqual({
      text: "Due Monday",
      tone: "soon",
    });
    // On a Sunday, Monday is tomorrow.
    expect(cardWhen(monday, SUNDAY)).toEqual({
      text: "Due tomorrow",
      tone: "soon",
    });
    // Anything after Monday is just its date.
    expect(cardWhen(upcoming({ due_on: "2026-10-27" }), FRIDAY)).toEqual({
      text: "Tue, Oct 27",
      tone: null,
    });
  });

  it("does not call a weekend date the next business day", () => {
    // A snooze can land on a Saturday. It is not Monday's work.
    expect(cardWhen(upcoming({ due_on: "2026-10-24" }), FRIDAY)).toEqual({
      text: "Sat, Oct 24",
      tone: null,
    });
    expect(cardWhen(upcoming({ due_on: "2026-10-25" }), SATURDAY)).toEqual({
      text: "Sun, Oct 25",
      tone: null,
    });
  });

  it("finds the next business day across a month's and a year's end", () => {
    const due = (due_on: string, today: string) =>
      cardWhen(upcoming({ due_on }), today);
    // Tuesday Mar 31 to Wednesday Apr 1.
    expect(due("2026-04-01", "2026-03-31")).toEqual({
      text: "Due tomorrow",
      tone: "soon",
    });
    // Friday Jul 31 to Monday Aug 3.
    expect(due("2026-08-03", "2026-07-31")).toEqual({
      text: "Due Monday",
      tone: "soon",
    });
    // Thursday Dec 31 to Friday Jan 1.
    expect(due("2027-01-01", "2026-12-31")).toEqual({
      text: "Due tomorrow",
      tone: "soon",
    });
  });

  it("goes by the day, not the bucket", () => {
    // An upcoming row whose day has come, on a page left open past midnight.
    expect(cardWhen(upcoming({ due_on: TODAY }), TODAY)).toEqual({
      text: "Due today",
      tone: "due",
    });
    expect(cardWhen(upcoming({ due_on: "2026-10-20" }), TODAY)).toEqual({
      text: "Due Oct 20",
      tone: "due",
    });
    // A follow-up that is not due yet reads like an upcoming one.
    expect(cardWhen(row({ due_on: "2026-10-23" }), TODAY)).toEqual({
      text: "Due tomorrow",
      tone: "soon",
    });
    expect(cardWhen(row({ due_on: "2026-10-26" }), FRIDAY)).toEqual({
      text: "Due Monday",
      tone: "soon",
    });
    expect(cardWhen(row({ due_on: "2026-10-27" }), TODAY)).toEqual({
      text: "Tue, Oct 27",
      tone: null,
    });
  });

  it("says nothing for a follow-up that has no day", () => {
    expect(cardWhen(row({ due_on: null }), TODAY)).toBeNull();
    expect(cardWhen(upcoming({ due_on: null }), TODAY)).toBeNull();
  });

  it("dates a reply by the age of its latest message, in New York days", () => {
    const age = (last_message_at: string) =>
      cardWhen(yourMove({ last_message_at }), TODAY);
    expect(age("2026-10-22T13:00:00.000Z")).toEqual({
      text: "Today",
      tone: null,
    });
    expect(age("2026-10-21T22:00:00.000Z")).toEqual({
      text: "Yesterday",
      tone: null,
    });
    expect(age("2026-10-20T14:00:00.000Z")).toEqual({
      text: "2 days ago",
      tone: null,
    });
    expect(age("2026-10-12T14:00:00.000Z")).toEqual({
      text: "10 days ago",
      tone: null,
    });
    // 23:30 on Oct 21 in New York is Oct 22 in UTC, but still yesterday.
    expect(age("2026-10-22T03:30:00.000Z")).toEqual({
      text: "Yesterday",
      tone: null,
    });
    // 00:30 on Oct 22 in New York is today.
    expect(age("2026-10-22T04:30:00.000Z")).toEqual({
      text: "Today",
      tone: null,
    });
  });

  it("dates a review card by its latest message, else its activity", () => {
    const review = (over: Partial<TodayRow>) =>
      row({
        state: "needs_review",
        bucket: "needs_review",
        due_on: null,
        reason: "Response needed has not been confirmed",
        ...over,
      });
    expect(
      cardWhen(review({ activity_at: "2026-10-19T15:00:00.000Z" }), TODAY),
    ).toEqual({ text: "3 days ago", tone: null });
    // The conversation's last message wins when both are there.
    expect(
      cardWhen(
        review({
          last_message_at: "2026-10-22T13:00:00.000Z",
          activity_at: "2026-10-17T15:00:00.000Z",
        }),
        TODAY,
      ),
    ).toEqual({ text: "Today", tone: null });
    expect(
      cardWhen(
        review({
          last_message_at: null,
          activity_at: "2026-10-21T15:00:00.000Z",
        }),
        TODAY,
      ),
    ).toEqual({ text: "Yesterday", tone: null });
    // Nothing to date it by, nothing to say.
    expect(cardWhen(review({}), TODAY)).toBeNull();
  });

  it("never says a message is from the future", () => {
    // A browser clock a little behind the server's.
    const tomorrowsMail = yourMove({
      last_message_at: "2026-10-23T14:00:00.000Z",
    });
    expect(cardWhen(tomorrowsMail, TODAY)).toEqual({
      text: "Today",
      tone: null,
    });
  });

  it("treats a meeting recap as a follow-up, by its due day", () => {
    expect(cardWhen(recap({ due_on: TODAY }), TODAY)).toEqual({
      text: "Due today",
      tone: "due",
    });
    expect(
      cardWhen(recap({ bucket: "coming_up", due_on: "2026-10-23" }), TODAY),
    ).toEqual({ text: "Due tomorrow", tone: "soon" });
    expect(
      cardWhen(recap({ bucket: "coming_up", due_on: "2026-10-26" }), TODAY),
    ).toEqual({ text: "Mon, Oct 26", tone: null });
  });

  it("has nothing to say for people and companies", () => {
    const notContacted = {
      state: "none" as const,
      bucket: null,
      due_on: null,
      reason: "Not contacted yet",
      people: undefined,
    };
    for (const kind of ["person", "company"] as const)
      expect(cardWhen(row({ ...notContacted, kind }), TODAY)).toBeNull();
    // The kind decides, even for a row that otherwise has a day to show.
    expect(cardWhen(row({ kind: "person" }), TODAY)).toBeNull();
    expect(cardWhen(row({ kind: "company" }), TODAY)).toBeNull();
  });

  it("works with no people at all", () => {
    const lone = yourMove({
      people: [],
      last_message_at: "2026-10-20T14:00:00.000Z",
    });
    expect(soleFirstName(lone)).toBeNull();
    expect(cardWhen(lone, TODAY)).toEqual({ text: "2 days ago", tone: null });
    // The sentence rules still read: nobody to name.
    expect(scheduledLine(upcoming({ people: [] })).text).toBe(
      "Reminder if no one answers · Pricing for the toolkit pilot",
    );
  });
});

describe("followupNote", () => {
  const note = (reason: string, over: Partial<TodayRow> = {}) =>
    followupNote(row({ reason, ...over }));

  it("says which follow-up this is", () => {
    expect(note("Follow-up 1 of 3")).toBe("First of three follow-ups.");
    expect(note("Follow-up 2 of 3")).toBe("Second of three follow-ups.");
    expect(note("Follow-up 3 of 3")).toBe("Third of three follow-ups.");
  });

  it("adds since when there has been no reply", () => {
    expect(
      note("Follow-up 1 of 3", { replied_at: "2026-10-13T15:00:00.000Z" }),
    ).toBe("First of three follow-ups. No reply since Oct 13.");
    expect(
      note("Follow-up 3 of 3", { replied_at: "2026-10-13T15:00:00.000Z" }),
    ).toBe("Third of three follow-ups. No reply since Oct 13.");
  });

  it("says when three follow-ups went unanswered", () => {
    expect(note("Check in after a quiet spell")).toBe(
      "No reply after three follow-ups.",
    );
    expect(
      note("Check in after a quiet spell", {
        replied_at: "2026-10-06T15:00:00.000Z",
      }),
    ).toBe("No reply after three follow-ups. The last went out Oct 6.");
  });

  it("says the date was yours when no email prompted the follow-up", () => {
    expect(note("Time to resume contact")).toBe(
      "The date you planned to reconnect.",
    );
    expect(note("Reminder date you picked")).toBe(
      "The reminder date you picked.",
    );
  });

  it("names the day for an agreed, away, snoozed or planned date", () => {
    const dated = { due_on: "2026-10-21" };
    expect(note("Agreed follow-up date", dated)).toBe(
      "You agreed to reconnect on Wed, Oct 21.",
    );
    expect(note("Away until this date", dated)).toBe(
      "Away until Wed, Oct 21.",
    );
    expect(note("Snoozed", dated)).toBe("Snoozed until Wed, Oct 21.");
    expect(note("Follow-up scheduled", dated)).toBe(
      "You planned to reconnect on Wed, Oct 21.",
    );
  });

  it("says when they came back from time away, not a date you planned", () => {
    // Away until Mar 9, a Monday: the reminder is due on Thursday.
    expect(
      note("Back from time away", {
        due_on: "2026-03-12",
        back_on: "2026-03-09",
      }),
    ).toBe("Back since Mar 9. No reply yet.");
  });

  it("says nothing about a date it was not given", () => {
    for (const reason of [
      "Agreed follow-up date",
      "Away until this date",
      "Snoozed",
      "Follow-up scheduled",
    ])
      expect(note(reason, { due_on: null })).toBeNull();
    expect(note("Back from time away")).toBeNull();
    // A recap that lost its meeting has no day to name.
    expect(followupNote(recap({ meeting: undefined }))).toBeNull();
  });

  it("asks about a meeting recap by the day the meeting started", () => {
    expect(followupNote(recap())).toBe(
      "You met on Mon, Oct 12. Anything to follow up?",
    );
    // 21:00 on Oct 12 in New York is Oct 13 in UTC.
    expect(
      followupNote(
        recap({
          meeting: {
            starts_at: "2026-10-13T01:00:00.000Z",
            ends_at: "2026-10-13T02:00:00.000Z",
          },
        }),
      ),
    ).toBe("You met on Mon, Oct 12. Anything to follow up?");
  });

  it("has no note where the card already says it all", () => {
    // A reply you owe, even under a follow-up reason.
    expect(followupNote(yourMove({ reason: "Follow-up 1 of 3" }))).toBeNull();
    expect(followupNote(yourMove())).toBeNull();
    // A conversation still waiting to be sorted.
    expect(note("Follow-up 1 of 3", { not_sorted: true })).toBeNull();
    // People and companies, whatever else the row says.
    const dated = { reason: "Snoozed", due_on: "2026-10-21" };
    expect(followupNote(row({ ...dated, kind: "person" }))).toBeNull();
    expect(followupNote(row({ ...dated, kind: "company" }))).toBeNull();
    // The same row as a conversation does have its note.
    expect(followupNote(row(dated))).toBe("Snoozed until Wed, Oct 21.");
  });

  it("has no note for a reason it does not know", () => {
    expect(note("Meeting scheduled")).toBeNull();
    expect(note("Reminder after your reply")).toBeNull();
    expect(note("Follow-up 4 of 3")).toBeNull();
  });
});

describe("splitUpcoming", () => {
  it("holds tomorrow's rows apart from the rest, in the given order", () => {
    const rows = [
      upcoming({ id: "a", due_on: "2026-10-23" }),
      upcoming({ id: "b", due_on: "2026-10-27" }),
      upcoming({ id: "c", due_on: "2026-10-23", reason: "Meeting scheduled" }),
      upcoming({ id: "d", due_on: "2026-10-23", reason: "Snoozed" }),
      upcoming({ id: "e", due_on: "2026-10-24" }),
    ];
    const { day, tomorrow, scheduled } = splitUpcoming(rows, TODAY);
    expect(day).toBe("2026-10-23");
    expect(tomorrow.map((r) => r.id)).toEqual(["a", "d"]);
    // A meeting tomorrow is a scheduled line, not a card.
    expect(scheduled.map((r) => r.id)).toEqual(["b", "c", "e"]);
  });

  it("makes Monday the next day from a Friday or a Saturday", () => {
    const rows = [
      upcoming({ id: "sat", due_on: "2026-10-24", reason: "Snoozed" }),
      upcoming({ id: "mon", due_on: "2026-10-26" }),
      upcoming({
        id: "mon-meeting",
        due_on: "2026-10-26",
        reason: "Meeting scheduled",
      }),
      upcoming({ id: "tue", due_on: "2026-10-27" }),
      upcoming({
        id: "mon-agreed",
        due_on: "2026-10-26",
        reason: "Agreed follow-up date",
      }),
    ];
    for (const today of [FRIDAY, SATURDAY]) {
      const { day, tomorrow, scheduled } = splitUpcoming(rows, today);
      expect(day).toBe("2026-10-26");
      expect(tomorrow.map((r) => r.id)).toEqual(["mon", "mon-agreed"]);
      // A snooze that lands on the weekend comes before the next day, so it
      // is a scheduled line.
      expect(scheduled.map((r) => r.id)).toEqual(["sat", "mon-meeting", "tue"]);
    }
  });

  it("makes Monday tomorrow on a Sunday", () => {
    const rows = [upcoming({ id: "mon", due_on: "2026-10-26" })];
    const { day, tomorrow } = splitUpcoming(rows, SUNDAY);
    expect(day).toBe("2026-10-26");
    expect(tomorrow.map((r) => r.id)).toEqual(["mon"]);
  });

  it("finds the next day across a month's and a year's end", () => {
    const split = (today: string, due_on: string) =>
      splitUpcoming([upcoming({ id: "a", due_on })], today);
    // Tuesday Mar 31 to Wednesday Apr 1.
    expect(split("2026-03-31", "2026-04-01").tomorrow).toHaveLength(1);
    // Friday Jul 31 to Monday Aug 3, not Saturday Aug 1.
    expect(split("2026-07-31", "2026-08-03").tomorrow).toHaveLength(1);
    expect(split("2026-07-31", "2026-08-01").tomorrow).toHaveLength(0);
    // Thursday Dec 31 to Friday Jan 1.
    expect(split("2026-12-31", "2027-01-01").tomorrow).toHaveLength(1);
  });

  it("handles no rows", () => {
    expect(splitUpcoming([], TODAY)).toEqual({
      day: "2026-10-23",
      tomorrow: [],
      scheduled: [],
    });
  });
});

describe("nextDayName", () => {
  it("says tomorrow when the next business day is tomorrow", () => {
    // Monday to Thursday, and Sunday, whose tomorrow is Monday.
    const days = ["2026-10-19", "2026-10-20", "2026-10-21", TODAY, SUNDAY];
    for (const day of days) expect(nextDayName(day)).toBe("tomorrow");
  });

  it("names Monday from a Friday or a Saturday", () => {
    expect(nextDayName(FRIDAY)).toBe("Monday");
    expect(nextDayName(SATURDAY)).toBe("Monday");
  });

  it("crosses a month's and a year's end", () => {
    expect(nextDayName("2026-03-31")).toBe("tomorrow");
    expect(nextDayName("2026-07-31")).toBe("Monday");
    expect(nextDayName("2026-12-31")).toBe("tomorrow");
    expect(nextDayName("2027-01-01")).toBe("Monday");
  });
});

describe("scheduledLine", () => {
  const title = "Pricing for the toolkit pilot";
  const line = (reason: string, over: Partial<TodayRow> = {}) =>
    scheduledLine(upcoming({ reason, people: [sam], ...over }));

  it("shows a meeting by its title, flagged as a meeting", () => {
    expect(line("Meeting scheduled")).toEqual({ text: title, meeting: true });
  });

  it("names the one person a follow-up waits on", () => {
    expect(line("Follow-up 1 of 3")).toEqual({
      text: `Reminder if Sam doesn't answer · ${title}`,
      meeting: false,
    });
    expect(line("Follow-up 2 of 3").text).toBe(
      `Second follow-up if Sam doesn't answer · ${title}`,
    );
    expect(line("Follow-up 3 of 3").text).toBe(
      `Third follow-up if Sam doesn't answer · ${title}`,
    );
  });

  it("speaks of a group as no one", () => {
    const group = { people: [dana, sam] };
    expect(soleFirstName(upcoming(group))).toBeNull();
    expect(line("Follow-up 1 of 3", group).text).toBe(
      `Reminder if no one answers · ${title}`,
    );
    expect(line("Follow-up 2 of 3", group).text).toBe(
      `Second follow-up if no one answers · ${title}`,
    );
    expect(line("Follow-up 3 of 3", group).text).toBe(
      `Third follow-up if no one answers · ${title}`,
    );
  });

  it("names a person stored as Last, First by their first name", () => {
    const varga = { id: "p-varga", name: "Varga, Aaron" };
    expect(line("Follow-up 1 of 3", { people: [varga] }).text).toBe(
      `Reminder if Aaron doesn't answer · ${title}`,
    );
  });

  it("speaks of an organisation as no one", () => {
    const edc = { id: "p-edc", name: "Valley EDC" };
    expect(soleFirstName(upcoming({ people: [edc] }))).toBeNull();
    expect(line("Follow-up 1 of 3", { people: [edc] }).text).toBe(
      `Reminder if no one answers · ${title}`,
    );
  });

  it("describes a date you chose without naming it", () => {
    expect(line("Agreed follow-up date").text).toBe(
      `Follow up, the date you agreed · ${title}`,
    );
    expect(line("Away until this date").text).toBe(
      `Away until this date · ${title}`,
    );
    expect(line("Snoozed").text).toBe(`Snoozed until this date · ${title}`);
    expect(line("Follow-up scheduled").text).toBe(
      `Follow up, the date you planned · ${title}`,
    );
  });

  it("falls back to the reason itself", () => {
    expect(line("Reminder after your reply")).toEqual({
      text: `Reminder after your reply · ${title}`,
      meeting: false,
    });
  });

  it("names a meeting recap once, and does not call it a meeting", () => {
    expect(
      scheduledLine(recap({ bucket: "coming_up", due_on: "2026-10-26" })),
    ).toEqual({ text: "Meeting recap: Toolkit intro call", meeting: false });
  });
});

describe("headingDate", () => {
  it("writes the weekday and date in New York", () => {
    expect(headingDate(NOW)).toBe("Thursday, October 22");
  });

  it("follows New York's midnight, not UTC's", () => {
    // 22:00 on Oct 22 in New York is already Oct 23 in UTC.
    expect(headingDate(new Date("2026-10-23T02:00:00.000Z"))).toBe(
      "Thursday, October 22",
    );
    // 00:00:30 on Oct 23 in New York.
    expect(headingDate(new Date("2026-10-23T04:00:30.000Z"))).toBe(
      "Friday, October 23",
    );
  });

  it("reads the clock when it is not given a time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    expect(headingDate()).toBe("Thursday, October 22");
  });
});

describe("syncedLabel", () => {
  const MIN = 60_000;
  const HR = 60 * MIN;
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

  it("says just now under a minute, minutes under an hour", () => {
    expect(syncedLabel(ago(20_000), NOW)).toEqual({
      text: "Synced just now",
      fresh: true,
    });
    expect(syncedLabel(ago(59_999), NOW).text).toBe("Synced just now");
    expect(syncedLabel(ago(MIN), NOW).text).toBe("Synced 1 min ago");
    expect(syncedLabel(ago(8 * MIN), NOW)).toEqual({
      text: "Synced 8 min ago",
      fresh: true,
    });
    expect(syncedLabel(ago(59 * MIN + 59_000), NOW).text).toBe(
      "Synced 59 min ago",
    );
  });

  it("says hours under a day, and the date after that", () => {
    expect(syncedLabel(ago(HR), NOW).text).toBe("Synced 1 hr ago");
    expect(syncedLabel(ago(5 * HR + 20 * MIN), NOW).text).toBe(
      "Synced 5 hr ago",
    );
    expect(syncedLabel(ago(23 * HR + 59 * MIN), NOW).text).toBe(
      "Synced 23 hr ago",
    );
    expect(syncedLabel(ago(24 * HR), NOW).text).toBe("Synced Oct 21");
    expect(syncedLabel("2026-10-20T15:00:00.000Z", NOW)).toEqual({
      text: "Synced Oct 20",
      fresh: false,
    });
  });

  it("dates an old sync on New York's calendar", () => {
    // 22:30 on Oct 19 in New York is already Oct 20 in UTC.
    expect(syncedLabel("2026-10-20T02:30:00.000Z", NOW).text).toBe(
      "Synced Oct 19",
    );
  });

  it("is fresh under 30 minutes, and not at 30", () => {
    expect(syncedLabel(ago(29 * MIN + 59_000), NOW)).toEqual({
      text: "Synced 29 min ago",
      fresh: true,
    });
    expect(syncedLabel(ago(30 * MIN), NOW)).toEqual({
      text: "Synced 30 min ago",
      fresh: false,
    });
    expect(syncedLabel(ago(3 * HR), NOW).fresh).toBe(false);
  });

  it("calls a sync a little ahead of this clock just now", () => {
    expect(syncedLabel(ago(-5_000), NOW)).toEqual({
      text: "Synced just now",
      fresh: true,
    });
  });

  it("reads the clock when it is not given a time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    expect(syncedLabel(ago(8 * MIN)).text).toBe("Synced 8 min ago");
  });
});

describe("an upcoming meeting's line", () => {
  it("gives its start time on New York's clock", () => {
    expect(meetingTime("2026-10-23T14:30:00.000Z")).toBe("10:30 AM");
    expect(meetingTime("2026-10-26T18:00:00.000Z")).toBe("2:00 PM");
    // After the clocks change, the same UTC hour is an hour earlier there.
    expect(meetingTime("2026-11-03T15:00:00.000Z")).toBe("10:00 AM");
  });

  it("says how many conversations wait on it", () => {
    expect(waitingLine(1)).toBe("1 conversation waits until then");
    expect(waitingLine(154)).toBe("154 conversations wait until then");
    expect(waitingLine(undefined)).toBeNull();
    expect(waitingLine(0)).toBeNull();
  });

  it("names three people and counts the rest", () => {
    const named = (n: number): TodayPerson[] =>
      Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Person ${i + 1}` }));
    expect(meetingPeople(named(2))).toEqual({ shown: named(2), more: 0 });
    expect(meetingPeople(named(5))).toEqual({ shown: named(3), more: 2 });
    expect(meetingPeople(undefined)).toEqual({ shown: [], more: 0 });
  });
});
