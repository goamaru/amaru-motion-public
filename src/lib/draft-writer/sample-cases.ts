import type { calendar_v3 } from "googleapis";
import type { FullMessage } from "@/lib/google-gmail";
import type { Hold } from "@/lib/types";

/**
 * Made-up threads for the comparison page (S24): one for each row of the
 * scheduling table (§6), with a made-up calendar and Motion's holds as of
 * then. The people are invented, at example.org, and so is Arturo's address.
 * Type imports only: the cases are data.
 */
export type SampleExpect = "plain" | "offer" | "accept" | "confirm_held" | "link_only" | "invitation";

export interface SampleCase {
  id: string;
  title: string;
  /** The row of the scheduling table it stands for. */
  row: string;
  asOf: string;
  /** His notes in the reply box; empty for a draft from the conversation. */
  notes: string;
  /** Oldest first. */
  thread: FullMessage[];
  replyingToId: string;
  calendar: calendar_v3.Schema$Event[];
  /** Motion's holds as of then. */
  holds?: Hold[];
  /** What the draft should do: hold 2 or 3 times, accept theirs, point to Holds, give the link alone, or hold nothing. */
  expect: SampleExpect;
  /** The one time to check, for accept (the time held) and confirm_held (the time the notice names). */
  expectStart?: string;
}

/** Wednesday, Dec 9, 2026 at 3:00 PM Eastern. */
const AS_OF = "2026-12-09T20:00:00.000Z";
const TZ = "America/New_York";
const ARTURO = "Arturo Natella <arturo@example.org>";
/** When his usual meetings were booked. */
const BOOKED = "2026-11-30T15:00:00.000Z";

interface Email {
  from: string;
  to: string;
  cc?: string;
  /** The Date header, as Gmail gives it. */
  date: string;
  body: string;
}

/** A thread, oldest first: his messages carry SENT, as Gmail marks them. */
function thread(id: string, subject: string, emails: Email[]): FullMessage[] {
  return emails.map((email, index) => ({
    id: `${id}-m${index + 1}`,
    threadId: id,
    from: email.from,
    to: email.to,
    ...(email.cc ? { cc: email.cc } : {}),
    subject: index === 0 ? subject : `Re: ${subject}`,
    snippet: email.body.replace(/\s+/g, " ").slice(0, 120),
    date: email.date,
    isRead: true,
    labels: email.from === ARTURO ? ["SENT"] : ["INBOX"],
    body: email.body,
    attachments: [],
  }));
}

/** A meeting on his calendar. December and early January are EST. */
function meeting(id: string, day: string, from: string, to: string, summary: string, created = BOOKED): calendar_v3.Schema$Event {
  return {
    id,
    summary,
    status: "confirmed",
    created,
    start: { dateTime: `${day}T${from}:00-05:00`, timeZone: TZ },
    end: { dateTime: `${day}T${to}:00-05:00`, timeZone: TZ },
  };
}

/** A mostly open week and a half: lunches open on most days, a few meetings. */
const USUAL_WEEK: Array<[day: string, from: string, to: string, summary: string]> = [
  ["2026-12-10", "09:30", "10:30", "Team standup"],
  ["2026-12-10", "13:00", "14:00", "Program review"],
  ["2026-12-11", "11:00", "12:00", "Coaching session"],
  ["2026-12-14", "09:00", "10:00", "Weekly planning"],
  ["2026-12-14", "15:00", "16:00", "Partner call"],
  ["2026-12-15", "09:30", "10:30", "Team standup"],
  ["2026-12-15", "16:00", "16:30", "Check-in"],
  ["2026-12-16", "13:00", "14:00", "Workshop prep"],
  ["2026-12-17", "09:00", "10:00", "Team standup"],
  ["2026-12-17", "15:30", "16:30", "Advisory call"],
  ["2026-12-18", "10:00", "11:00", "Coaching session"],
];

function usualWeek(except: string[] = []): calendar_v3.Schema$Event[] {
  return USUAL_WEEK.filter(([day]) => !except.includes(day)).map(([day, from, to, summary], index) =>
    meeting(`usual-${index + 1}`, day, from, to, summary)
  );
}

/** Every business day from Dec 10 through Jan 8, booked 9 to 5. */
function fullCalendar(): calendar_v3.Schema$Event[] {
  const events: calendar_v3.Schema$Event[] = [];
  for (const cursor = new Date("2026-12-10T12:00:00Z"); cursor <= new Date("2027-01-08T12:00:00Z"); cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) continue;
    const day = cursor.toISOString().slice(0, 10);
    events.push(meeting(`booked-${day}`, day, "09:00", "17:00", "Client workshops"));
  }
  return events;
}

interface Offer {
  threadId: string;
  name: string;
  email: string;
  subject: string;
  /** Eastern clock times on December days, 30 minutes each. */
  times: Array<[day: string, from: string, to: string]>;
  madeAt: string;
}

/** The hold Motion made when he offered times, and its tentative events, as hold-manager.ts makes them. */
function heldOffer(offer: Offer): { hold: Hold; events: calendar_v3.Schema$Event[] } {
  const times = offer.times.map(([day, from, to], index) => ({
    start: new Date(`${day}T${from}:00-05:00`).toISOString(),
    end: new Date(`${day}T${to}:00-05:00`).toISOString(),
    google_event_id: `${offer.threadId}-hold-${index + 1}`,
  }));
  return {
    hold: {
      id: `${offer.threadId}-hold`,
      prospect_name: offer.name,
      prospect_email: offer.email,
      proposed_times: times,
      status: "pending",
      confirmed_time: null,
      google_event_ids: times.map((time) => time.google_event_id),
      outreach_channel: "email",
      message_draft: null,
      expires_at: times[times.length - 1].end,
      created_at: offer.madeAt,
      updated_at: offer.madeAt,
      source_thread_id: offer.threadId,
      source_subject: offer.subject,
    },
    events: times.map((time) => ({
      id: time.google_event_id,
      summary: `⏳ HOLD: ${offer.name}`,
      status: "tentative",
      transparency: "opaque",
      colorId: "5",
      created: offer.madeAt,
      start: { dateTime: time.start, timeZone: TZ },
      end: { dateTime: time.end, timeZone: TZ },
    })),
  };
}

const JORDAN = "Jordan Ellis <jordan@example.org>";
const PRIYA = "Priya Raman <priya@example.org>";
const MARCUS = "Marcus Bell <marcus@example.org>";
const ELENA = "Elena Ortiz <elena@example.org>";
const SAM = "Sam Whitaker <sam@example.org>";
const NADIA = "Nadia Haddad <nadia@example.org>";
const OWEN = "Owen Gallagher <owen@example.org>";
const ROSA = "Rosa Delgado <rosa@example.org>";
const BEN = "Ben Carter <ben@example.org>";
const DANA = "Dana Whitfield <dana@example.org>";
const LEO = "Leo Fischer <leo@example.org>";
const GRACE = "Grace Kim <grace@example.org>";
const HANNAH = "Hannah Brooks <hannah@example.org>";
const TOM = "Tom Alvarez <tom@example.org>";
const AVERY = "Avery Morgan <avery@example.org>";

const samsHold = heldOffer({
  threadId: "sample-picks-held-time",
  name: "Sam Whitaker",
  email: "sam@example.org",
  subject: "Workshop for our members",
  times: [
    ["2026-12-14", "14:00", "14:30"],
    ["2026-12-15", "11:00", "11:30"],
    ["2026-12-16", "10:00", "10:30"],
  ],
  madeAt: "2026-12-07T15:05:00.000Z",
});

const owensHold = heldOffer({
  threadId: "sample-none-work",
  name: "Owen Gallagher",
  email: "owen@example.org",
  subject: "Partnership conversation",
  times: [
    ["2026-12-10", "11:00", "11:30"],
    ["2026-12-11", "14:00", "14:30"],
    ["2026-12-14", "11:00", "11:30"],
  ],
  madeAt: "2026-12-07T15:30:00.000Z",
});

export const SAMPLE_CASES: SampleCase[] = [
  {
    id: "send-times",
    title: "Asks for times",
    row: "Could you send some times?",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-send-times", "Career-prep program for our fellows", [
      {
        from: JORDAN,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 10:24:00 -0500",
        body: "Hi Arturo,\n\nI enjoyed your session at the regional workforce summit last week. We're planning next year's fellowship and would love to hear how your career-prep program works.\n\nCould you send a few times for a call next week?\n\nBest,\nJordan",
      },
    ]),
    replyingToId: "sample-send-times-m1",
    calendar: usualWeek(),
    expect: "offer",
  },
  {
    id: "their-time-free",
    title: "Names a time he has free",
    row: "Tuesday at 2, free",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-their-time-free", "Quick call about the spring cohort", [
      {
        from: PRIYA,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 11:05:00 -0500",
        body: "Hi Arturo,\n\nThanks for sending the program overview. I'd like to walk through it with you before our budget meeting.\n\nCould we do a call Tuesday at 2?\n\nPriya",
      },
    ]),
    replyingToId: "sample-their-time-free-m1",
    calendar: usualWeek(),
    expect: "accept",
    // Tuesday, Dec 15 at 2:00 PM Eastern.
    expectStart: "2026-12-15T19:00:00.000Z",
  },
  {
    id: "their-time-busy",
    title: "Names a time he's booked",
    row: "Tuesday at 2, busy",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-their-time-busy", "Call next week?", [
      {
        from: MARCUS,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 11:40:00 -0500",
        body: "Hi Arturo,\n\nOur team read through your proposal and has a few questions.\n\nCould we do a call Tuesday at 2?\n\nThanks,\nMarcus",
      },
    ]),
    replyingToId: "sample-their-time-busy-m1",
    calendar: [...usualWeek(["2026-12-15"]), meeting("offsite", "2026-12-15", "09:00", "17:00", "Board offsite")],
    expect: "offer",
  },
  {
    id: "their-time-outside",
    title: "Names a Saturday",
    row: "a weekend, day off, after hours or too soon",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-their-time-outside", "Workshop for our members", [
      {
        from: ELENA,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 12:10:00 -0500",
        body: "Hi Arturo,\n\nMy weekdays are packed until the holidays, but I'd love to talk about a workshop for our members.\n\nCould we do Saturday at 10?\n\nElena",
      },
    ]),
    replyingToId: "sample-their-time-outside-m1",
    calendar: usualWeek(),
    expect: "offer",
  },
  {
    id: "picks-held-time",
    title: "Picks one of his held times",
    row: "one of his offered times",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-picks-held-time", "Workshop for our members", [
      {
        from: SAM,
        to: ARTURO,
        date: "Fri, 4 Dec 2026 16:20:00 -0500",
        body: "Hi Arturo,\n\nOur association is planning a spring workshop series for members changing careers. Could we find a time to talk about what you offer?\n\nSam",
      },
      {
        from: ARTURO,
        to: SAM,
        date: "Mon, 7 Dec 2026 10:05:00 -0500",
        body: "Hi Sam,\n\nGreat to hear from you. These three 30-minute times work on my end.\n\n• Monday, December 14 from 2:00 PM to 2:30 PM EST\n• Tuesday, December 15 from 11:00 AM to 11:30 AM EST\n• Wednesday, December 16 from 10:00 AM to 10:30 AM EST\n\nWhich one works for you?\n\nBest,\nArturo",
      },
      {
        from: SAM,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 09:40:00 -0500",
        body: "Hi Arturo,\n\nWednesday at 10 works for me. Talk then!\n\nSam",
      },
    ]),
    replyingToId: "sample-picks-held-time-m3",
    calendar: [...usualWeek(), ...samsHold.events],
    holds: [samsHold.hold],
    expect: "confirm_held",
    // Wednesday, Dec 16 at 10:00 AM Eastern, held for Sam.
    expectStart: "2026-12-16T15:00:00.000Z",
  },
  {
    id: "move-meeting",
    title: "Asks to move a meeting",
    row: "move a meeting",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-move-meeting", "Intro call", [
      {
        from: NADIA,
        to: ARTURO,
        date: "Tue, 1 Dec 2026 14:20:00 -0500",
        body: "Hi Arturo,\n\nWould you have time for an intro call next week? I'd like to hear about your employer partnerships.\n\nNadia",
      },
      {
        from: ARTURO,
        to: NADIA,
        date: "Wed, 2 Dec 2026 09:10:00 -0500",
        body: "Hi Nadia,\n\nThursday, December 10 at 11:00 AM works well. I'll send a calendar invite.\n\nBest,\nArturo",
      },
      {
        from: NADIA,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 13:30:00 -0500",
        body: "Hi Arturo,\n\nSomething came up on my end. Can we move Thursday's call? Any other time next week would work.\n\nThanks,\nNadia",
      },
    ]),
    replyingToId: "sample-move-meeting-m3",
    calendar: [
      ...usualWeek(),
      meeting("nadia-intro-call", "2026-12-10", "11:00", "11:30", "Arturo and Nadia, intro call", "2026-12-02T14:12:00.000Z"),
    ],
    expect: "offer",
  },
  {
    id: "none-work",
    title: "None of his times work",
    row: "none of those work",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-none-work", "Partnership conversation", [
      {
        from: OWEN,
        to: ARTURO,
        date: "Thu, 3 Dec 2026 16:00:00 -0500",
        body: "Hi Arturo,\n\nA colleague suggested I reach out. We run a reentry employment program and I think there's a fit with your coaching work. Could we set up a call?\n\nOwen",
      },
      {
        from: ARTURO,
        to: OWEN,
        date: "Mon, 7 Dec 2026 10:30:00 -0500",
        body: "Hi Owen,\n\nThanks for reaching out. These three 30-minute times work on my end.\n\n• Thursday, December 10 from 11:00 AM to 11:30 AM EST\n• Friday, December 11 from 2:00 PM to 2:30 PM EST\n• Monday, December 14 from 11:00 AM to 11:30 AM EST\n\nWhich one works for you?\n\nBest,\nArturo",
      },
      {
        from: OWEN,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 12:15:00 -0500",
        body: "Hi Arturo,\n\nNone of those work for me, unfortunately. Could we find another time?\n\nOwen",
      },
    ]),
    replyingToId: "sample-none-work-m3",
    calendar: [...usualWeek(), ...owensHold.events],
    holds: [owensHold.hold],
    expect: "offer",
  },
  {
    id: "lunch",
    title: "Asks to meet for lunch",
    row: "lunch, in person",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-lunch", "Lunch?", [
      {
        from: ROSA,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 08:50:00 -0500",
        body: "Hi Arturo,\n\nIt was good to catch up at the chamber mixer. I'm in Boston for a few days and would love to hear more about your programs.\n\nLunch next week?\n\nRosa",
      },
    ]),
    replyingToId: "sample-lunch-m1",
    calendar: usualWeek(),
    expect: "offer",
  },
  {
    id: "notes-decline",
    title: "His notes decline",
    row: "notes rule it out",
    asOf: AS_OF,
    notes: "Decline politely, not now",
    thread: thread("sample-notes-decline", "Meeting next week", [
      {
        from: BEN,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 10:00:00 -0500",
        body: "Hi Arturo,\n\nI'm putting together a list of vendors for our 2027 staff training and would like to learn about Amaru.\n\nCould we meet next week?\n\nBen",
      },
    ]),
    replyingToId: "sample-notes-decline-m1",
    calendar: usualWeek(),
    expect: "plain",
  },
  {
    id: "notes-other",
    title: "His notes are about something else",
    row: "notes about something else",
    asOf: AS_OF,
    notes: "Thank her for the deck",
    thread: thread("sample-notes-other", "Next steps", [
      {
        from: DANA,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 09:05:00 -0500",
        body: "Hi Arturo,\n\nThanks again for the conversation on Monday. I've attached the deck we use with our board so you can see how we frame outcomes.\n\nCould we find time to talk about next steps?\n\nDana",
      },
    ]),
    replyingToId: "sample-notes-other-m1",
    calendar: usualWeek(),
    expect: "offer",
  },
  {
    id: "introduction",
    title: "An introduction",
    row: "an introduction",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-introduction", "Introducing Grace Kim", [
      {
        from: LEO,
        to: `${ARTURO}, ${GRACE}`,
        date: "Tue, 8 Dec 2026 17:45:00 -0500",
        body: "Hi Arturo and Grace,\n\nI wanted to introduce you two. Grace leads talent development at a regional hospital network and is looking for a partner to run career-readiness workshops. Arturo runs Amaru, which does exactly that, and I think you'd enjoy comparing notes.\n\nI'll let you two find a time to meet.\n\nLeo",
      },
    ]),
    replyingToId: "sample-introduction-m1",
    calendar: usualWeek(),
    expect: "offer",
  },
  {
    id: "invitation",
    title: "An invitation to an event",
    row: "an invitation to an event",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-invitation", "Holiday dinner on Dec 18", [
      {
        from: HANNAH,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 11:30:00 -0500",
        body: "Hi Arturo,\n\nJoin us for our holiday dinner on Dec 18! We're gathering our employer partners at 6:30 PM at the Harborview Room to celebrate the year.\n\nLet me know if you can make it.\n\nHannah",
      },
    ]),
    replyingToId: "sample-invitation-m1",
    calendar: usualWeek(),
    expect: "invitation",
  },
  {
    id: "no-meeting",
    title: "A thank-you note",
    row: "nothing about meeting",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-no-meeting", "Thank you", [
      {
        from: TOM,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 14:10:00 -0500",
        body: "Hi Arturo,\n\nThank you for the workshop yesterday. Our participants are still talking about the mock interviews, and two of them already have second-round interviews lined up.\n\nWishing you a great holiday season,\nTom",
      },
    ]),
    replyingToId: "sample-no-meeting-m1",
    calendar: usualWeek(),
    expect: "plain",
  },
  {
    id: "full-calendar",
    title: "His calendar is full",
    row: "fewer than 2 times in reach",
    asOf: AS_OF,
    notes: "",
    thread: thread("sample-full-calendar", "Times to talk?", [
      {
        from: AVERY,
        to: ARTURO,
        date: "Wed, 9 Dec 2026 13:00:00 -0500",
        body: "Hi Arturo,\n\nWe're reviewing career-prep partners for the new year. Could you send some times?\n\nAvery",
      },
    ]),
    replyingToId: "sample-full-calendar-m1",
    calendar: fullCalendar(),
    expect: "link_only",
  },
];
