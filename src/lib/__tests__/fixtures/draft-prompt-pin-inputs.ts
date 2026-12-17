import type { DraftContext, DraftFacts } from "@/lib/draft-prompt";
import type { FullMessage } from "@/lib/google-gmail";

/*
 * The inputs today's prompt is pinned on. draft-prompt-pin.json holds what
 * buildSystemPrompt printed for each at commit ef54a67, before the one-writer
 * work touched draft-prompt.ts, with the clock at PIN_NOW. Type imports only,
 * so the same file runs against that commit.
 */

export const PIN_NOW = "2026-12-09T20:00:00.000Z";

export interface PinCase {
  name: string;
  context?: DraftContext;
  facts?: DraftFacts;
  instruction?: string;
}

const ARTURO = "Arturo Natella <arturo@example.org>";
const DANA = "Dana Whitfield <dana@example.org>";
const TODAY = "Wednesday, December 9, 2026";
const TZ = "America/New_York";

const message = (overrides: Partial<FullMessage>): FullMessage => ({
  id: "m1", threadId: "t1", from: DANA, to: ARTURO, subject: "Spring cohort", snippet: "",
  date: "2026-12-08T15:00:00.000Z", isRead: true, body: "", attachments: [],
  ...overrides,
});

const danaFirst = message({
  id: "m1", date: "2026-12-01T14:00:00.000Z",
  body: "Hi Arturo,\n\nWe're planning a spring cohort of 40 career changers and would love your help.\n\nDana",
});
const arturoSent = message({
  id: "m2", from: ARTURO, to: DANA, labels: ["SENT"], date: "2026-12-07T14:00:00.000Z",
  body: "<p>Hi Dana,</p><p>Here's the deck we discussed. Happy to walk through it.</p>",
});
const danaReply = message({
  id: "m3", cc: "Priya Shah <priya@example.org>", date: "2026-12-08T15:00:00.000Z",
  body: [
    "Hi Arturo,",
    "",
    "Thanks for the deck. Could we talk next week about pricing for the spring cohort? Will you be at the Boston summit on the 3rd?",
    "",
    "Dana",
    "",
    `On Mon, Dec 7, 2026 at 9:00 AM ${ARTURO} wrote:`,
    "> Hi Dana,",
    "> Here's the deck we discussed. Happy to walk through it.",
  ].join("\n"),
});
const unsent = message({ id: "m4", from: ARTURO, to: DANA, labels: ["DRAFT"], body: "Hi Dana, yes to the summit" });

const contactHistory: NonNullable<DraftFacts["contactHistory"]> = {
  name: "Dana Whitfield",
  jobTitle: "Director of Programs",
  company: "Example Workforce Board",
  lifecycleStage: "opportunity",
  lastContactedAt: "2026-12-07T14:00:00.000Z",
  deals: [{ name: "Spring cohort coaching", stage: "proposal" }, { name: "Fall pilot", stage: "" }],
  recentActivity: [
    { type: "email", subject: "Deck", body: "Sent the deck   we discussed.", timestamp: "2026-12-07T14:00:00.000Z" },
    { type: "note", subject: "", body: "", timestamp: "" },
  ],
};

const holds = (meetingMode: "zoom" | "in_person"): NonNullable<DraftFacts["calendarHolds"]> => ({
  meetingTypeName: meetingMode === "zoom" ? "Intro call" : "Lunch",
  durationMinutes: meetingMode === "zoom" ? 30 : 60,
  meetingMode,
  slots: [
    { start: "2026-12-16T15:00:00.000Z", end: "2026-12-16T15:30:00.000Z" },
    { start: "2026-12-17T20:00:00.000Z", end: "2026-12-17T20:30:00.000Z" },
    { start: "2026-12-18T17:00:00.000Z", end: "2026-12-18T18:00:00.000Z" },
  ],
});

const base: DraftFacts = { today: TODAY, timeZone: TZ, bookingLink: "", availability: [], schedulingRequested: false };

export const PIN_CASES: PinCase[] = [
  {
    // An empty box's first draft: no calendar action, the saved link withheld, every thread section present.
    name: "reply",
    context: {
      mode: "reply", instructionMode: "thread", tone: "warm-executive", schedulingMode: "manual",
      recipientHeader: DANA, replyingTo: danaReply, thread: [danaFirst, arturoSent, danaReply, unsent],
    },
    facts: {
      ...base, bookingLink: "https://cal.example.org/arturo", contactHistory,
      voiceExamples: "Hi Sam,\n\nGreat to hear from you. Thursday works on my end.\n\nArturo",
    },
    instruction: "Draft a reply to the selected email using the conversation. Leave any unknown answers as clearly bracketed placeholders for me to fill in.",
  },
  {
    // His notes, with held times to offer and the saved link included.
    name: "reply-notes",
    context: { mode: "reply", instructionMode: "notes", tone: "direct-executive", replyingTo: danaReply, thread: [danaReply] },
    facts: {
      ...base, bookingLink: "https://cal.example.org/arturo/intro", schedulingRequested: true,
      calendarHolds: holds("zoom"), contactHistory,
    },
    instruction: "yes glad to talk pricing. offer the held times",
  },
  {
    // Times were asked for but none could be held, and there's no saved link.
    name: "new",
    context: { mode: "new", instructionMode: "brief", tone: "concise", recipientHeader: "Owen Park <owen@example.org>" },
    facts: { ...base, schedulingRequested: true },
    instruction: "Ask Owen to meet next week about the hiring pilot",
  },
  {
    // A forward whose calendar couldn't be read, with notes that ask for his calendar link.
    name: "forward",
    context: {
      mode: "forward", instructionMode: "brief", schedulingMode: "manual",
      replyingTo: message({
        id: "f1", subject: "Fwd: Pricing", from: ARTURO, to: "Ben Ortiz <ben@example.org>",
        body: "---------- Forwarded message ---------\nFrom: Hannah Lee <hannah@example.org>\nSubject: Pricing\n\nCould you share pricing for 40 seats?\n\n> An older quoted line",
      }),
      thread: [message({ id: "f0", from: "Hannah Lee <hannah@example.org>", body: "Could you share pricing for 40 seats?" })],
    },
    facts: {
      ...base, bookingLink: "https://cal.example.org/arturo", schedulingRequested: true,
      availabilityError: "Calendar lookup failed",
    },
    instruction: "Forward this to Ben and send my calendar link",
  },
  {
    // A new email with the saved link and open times.
    name: "new-booking-link",
    context: { mode: "new", tone: "warm-executive", recipientHeader: "Rosa Diaz <rosa@example.org>" },
    facts: {
      ...base, bookingLink: "https://cal.example.org/arturo", schedulingRequested: true,
      voiceExamples: "Hi Sam,\n\nGreat to hear from you.\n\nArturo",
      availability: [
        { dateLabel: "Thursday, Dec 10", windows: ["9:00 AM–11:00 AM EST", "2:00 PM–4:00 PM EST"] },
        { dateLabel: "Friday, Dec 11", windows: ["10:00 AM–12:00 PM EST"] },
      ],
    },
    instruction: "Invite Rosa to a call about the spring cohort",
  },
  {
    // A new email with held times for an in-person meeting.
    name: "new-holds",
    context: { mode: "new", instructionMode: "notes", recipientHeader: "Rosa Diaz <rosa@example.org>" },
    facts: { ...base, bookingLink: "https://cal.example.org/arturo/lunch", schedulingRequested: true, calendarHolds: holds("in_person") },
    instruction: "lunch with Rosa, offer the held times",
  },
  {
    name: "reply-polish",
    context: { mode: "reply", instructionMode: "polish", replyingTo: danaReply, thread: [danaReply] },
    instruction: "thanks for sharing, ill look at it this week",
  },
  {
    name: "boss-test",
    context: { mode: "new", instructionMode: "boss_test" },
    facts: base,
    instruction: "Hi Owen,\n\nJust checking in on the pilot. Sorry to bother you.\n\nArturo",
  },
  { name: "nothing" },
];
