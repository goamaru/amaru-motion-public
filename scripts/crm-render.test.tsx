/** Synthetic-only visual harness: never imports server code, credentials, or source clients. */
import { it, vi, expect } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  within,
} from "@testing-library/react";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CrmProvider } from "@/components/crm/CrmProvider";
import { CrmApp } from "@/components/crm/CrmApp";
import { AddToPipeline } from "@/components/email/add-to-pipeline";
// Pure arithmetic, no server: the function that makes the board card's numbers.
import { summarizeBilling } from "@/lib/crm/billing/summary";
// Pure calendar arithmetic on New York days: Today's fixtures are dated from
// the day the harness runs, so its labels ("Due today", "Due tomorrow", "Due
// Monday") come out right whenever it runs.
import {
  addDays,
  businessDays,
  dayInNewYork,
  nextBusinessDay,
} from "@/lib/crm/dates";
// Pure: which of Upcoming's rows are its next day's cards, and its meetings folded once.
import { isNextDayCard } from "@/lib/crm/followups";
import { foldUpcomingMeetings, type UpcomingMeeting } from "@/lib/crm/upcoming";
import type {
  DealBilling,
  DealInvoice,
  DealRate,
  DealWork,
  TodayPerson,
  TodayRow,
  WaveLink,
} from "@/lib/crm/types";
// Types only, erased at build: the shape of the messages the thread route returns.
import type { FullMessage, InboxMessage } from "@/lib/google-gmail";
const out = process.env.CRM_PREVIEW_DIR ?? "/tmp/motion-crm-preview";
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = {
  id: id(20),
  name: "Northstar Workforce Alliance",
  source: "manual",
  category: "Workforce board",
  priority: "top10",
  website: "https://example.org",
  description:
    "A regional workforce organization connecting training providers with employers.",
  notes: "Interested in a pilot for career preparation.",
  ai_summary:
    "The team is exploring a pilot. Sam asked for a program outline before the October meeting.",
  ai_summary_at: "2026-10-07T12:00:00Z",
  people_count: 2,
  open_values: { USD: 2400000 },
  last_contact_at: "2026-10-06T12:00:00Z",
  followup_status: "your_move",
  next_followup: "2026-10-08",
};
const people = [
  {
    id: id(1),
    name: "Sam Rivera",
    title: "Director of Programs",
    company_id: company.id,
    company_name: company.name,
    relationship: "prospect",
    category: "Workforce board",
    priority: "top10",
    notes: "Discuss a small cohort pilot and staff training.",
    last_contact_at: "2026-10-06T12:00:00Z",
    followup_status: "your_move",
    next_followup: "2026-10-08",
    draft_ids: ["draft-demo"],
    identities: [
      { kind: "email", value: "sam@example.org" },
      { kind: "linkedin", value: "https://www.linkedin.com/in/example" },
    ],
  },
  {
    id: id(2),
    name: "Jordan Ellis",
    title: "Partnerships Manager",
    company_id: company.id,
    company_name: company.name,
    relationship: "partner",
    category: "Nonprofit",
    priority: "high",
    notes: "Reconnect after their fall planning cycle.",
    last_contact_at: "2026-10-03T12:00:00Z",
    followup_status: "coming_up",
    next_followup: "2026-10-14",
    draft_ids: [],
    identities: [{ kind: "email", value: "jordan@example.org" }],
  },
  {
    id: id(3),
    name: "Morgan Chen",
    title: "Executive Director",
    company_id: null,
    company_name: null,
    relationship: "funder",
    category: "Foundation",
    priority: "high",
    notes: "Warm introduction from a program partner.",
    last_contact_at: null,
    followup_status: "none",
    draft_ids: [],
    identities: [{ kind: "email", value: "morgan@example.org" }],
  },
];
const stages = [
  { key: "exploring", label: "Exploring", kind: "open" },
  { key: "meeting", label: "Meeting", kind: "open" },
  { key: "proposal", label: "Proposal", kind: "open" },
  { key: "trial", label: "Trial", kind: "open" },
  { key: "customer", label: "Customer", kind: "won" },
  { key: "parked", label: "Parked", kind: "parked" },
  { key: "not_a_fit", label: "Not a fit", kind: "lost" },
];
const deals = stages.slice(0, 4).map((s, n) => ({
  id: id(30 + n),
  name: [
    "Career readiness pilot",
    "Partner program",
    "Spring cohort",
    "Staff training",
  ][n],
  company_id: company.id,
  company_name: company.name,
  stage: s.key,
  value_cents: [1500000, 900000, 1800000, 600000][n],
  currency: "USD",
  revision: 3,
  next_step: [
    "Share program outline",
    "Confirm meeting agenda",
    "Review scope together",
    "Collect participant feedback",
  ][n],
  next_step_on: "2026-10-12",
  notes: "A focused initial engagement with room to grow.",
  ai_summary: "Scope and next steps are being discussed with the program team.",
}));
// An ongoing deal, as in the spec: rates, three lines still to bill ($450) and
// three invoices. August's is overdue and the rest are paid, so $1,200 is owed,
// and August and September average $1,600 a month. The summary is worked out
// for a fixed day, so the numbers don't drift as the real date moves on.
const ongoingDeal = {
  id: id(34),
  name: "Coaching partnership",
  company_id: company.id,
  company_name: company.name,
  stage: "customer",
  pricing: "ongoing",
  value_cents: null,
  currency: "USD",
  revision: 3,
  next_step: "Agree the rates for spring",
  next_step_on: "2026-10-23",
  notes: "Coaching for people the partner refers, billed as the work happens.",
  ai_summary:
    "Coaching is billed monthly. The partner asked about a spring workshop.",
};
// A deal with a person, not a company: Morgan has none.
const personDeal = {
  id: id(35),
  name: "Career coaching",
  company_id: null,
  company_name: null,
  people: [{ id: people[2].id, name: people[2].name }],
  stage: "exploring",
  value_cents: 250000,
  currency: "USD",
  revision: 1,
  next_step: "Send coaching options",
  next_step_on: "2026-10-15",
  notes: "Coaching for herself while she changes roles.",
  ai_summary: null,
};
// The board's totals by stage, the one-amount deals only.
const boardTotals = Object.values(
  [...deals, personDeal].reduce<
    Record<string, { stage: string; currency: string; count: number; value: number }>
  >((all, d) => {
    const total = (all[d.stage] ??= {
      stage: d.stage,
      currency: d.currency,
      count: 0,
      value: 0,
    });
    total.count += 1;
    total.value += d.value_cents;
    return all;
  }, {}),
).map(({ value, ...total }) => ({ ...total, value_cents: String(value) }));
const rate = (
  n: number,
  name: string,
  dollars: number,
  unit: DealRate["unit"],
): DealRate => ({
  id: id(70 + n),
  deal_id: ongoingDeal.id,
  name,
  amount_cents: dollars * 100,
  unit,
});
const ongoingRates = [
  rate(0, "Coaching", 150, "hour"),
  rate(1, "Workshop", 800, "flat"),
  rate(2, "Intro call", 100, "session"),
];
const workLine = (
  n: number,
  worked_on: string,
  description: string,
  dollars: number,
  rate_name: string | null = null,
): DealWork => ({
  id: id(80 + n),
  deal_id: ongoingDeal.id,
  worked_on,
  description,
  amount_cents: dollars * 100,
  currency: "USD",
  rate_name,
  quantity: rate_name ? "1.00" : null,
  invoice_id: null,
  copied_at: null,
});
const ongoingWork = [
  workLine(0, "2026-10-14", "Coaching, J. Smith, 1 hr", 150, "Coaching"),
  workLine(1, "2026-10-15", "Workshop prep", 200),
  workLine(2, "2026-10-16", "Intro call", 100, "Intro call"),
];
const alliance = { id: "customer-alliance", name: company.name };
const institute = {
  id: "customer-institute",
  name: "Northstar Training Institute",
};
const waveInvoice = (
  n: number,
  customer: { id: string; name: string },
  more: Pick<DealInvoice, "invoice_number" | "invoice_date" | "due_date"> & {
    status: string;
    dollars: number;
    owed: number;
    what: string;
  },
): DealInvoice => ({
  id: id(90 + n),
  deal_id: ongoingDeal.id,
  wave_invoice_id: `wave-${more.invoice_number}`,
  wave_customer_id: customer.id,
  customer_name: customer.name,
  invoice_number: more.invoice_number,
  invoice_date: more.invoice_date,
  due_date: more.due_date,
  status: more.status,
  currency: "USD",
  total_cents: more.dollars * 100,
  paid_cents: (more.dollars - more.owed) * 100,
  due_cents: more.owed * 100,
  view_url: `https://example.com/wave/invoices/${more.invoice_number}`,
  lines: [
    { description: more.what, quantity: "1", total_cents: more.dollars * 100 },
  ],
  left_out: false,
  removed_at: null,
});
const ongoingInvoices = [
  waveInvoice(0, alliance, {
    invoice_number: "1021",
    invoice_date: "2026-08-29",
    due_date: "2026-09-12",
    status: "OVERDUE",
    dollars: 1200,
    owed: 1200,
    what: "Career coaching, August",
  }),
  waveInvoice(1, institute, {
    invoice_number: "1022",
    invoice_date: "2026-09-30",
    due_date: "2026-10-14",
    status: "PAID",
    dollars: 2000,
    owed: 0,
    what: "Coaching and a workshop, September",
  }),
  waveInvoice(2, alliance, {
    invoice_number: "1023",
    invoice_date: "2026-10-09",
    due_date: "2026-10-23",
    status: "PAID",
    dollars: 1600,
    owed: 0,
    what: "Career coaching, October",
  }),
];
// Read eight minutes ago, with some seconds to spare so it still says 8.
const syncedAt = new Date(Date.now() - (8 * 60 + 20) * 1000).toISOString();
const ongoingLinks: WaveLink[] = [alliance, institute].map((customer) => ({
  customer_id: customer.id,
  customer_name: customer.name,
  last_good_at: syncedAt,
  last_error: null,
  last_error_at: null,
}));
const ongoingBilling: DealBilling = {
  rates: ongoingRates,
  work: ongoingWork,
  invoices: ongoingInvoices,
  links: ongoingLinks,
  summary: summarizeBilling({
    currency: "USD",
    invoices: ongoingInvoices,
    work: ongoingWork,
    today: "2026-10-17",
  }),
};
// ---- Today: the queues, the side column and the email behind each card ----
// Sample names, companies and example.* addresses only. Every day below is
// counted from the day the harness runs, in New York, so "Due today", "Due
// tomorrow" and "Due Monday" are right whenever it runs.
const todayDay = dayInNewYork();
const nextDay = nextBusinessDay(todayDay);
/** An instant `daysBack` days ago, mid-day in New York (15:00 UTC is 10 or 11
 * o'clock there), so its calendar day never depends on the hour of the run. */
const dayAt = (daysBack: number, hour = 15, minute = 0) =>
  `${addDays(todayDay, -daysBack)}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;
/** The business day `count` before `day`. */
function businessDaysBefore(day: string, count: number) {
  let result = day;
  for (let n = 0; n < count; ) {
    result = addDays(result, -1);
    const weekday = new Date(`${result}T12:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) n++;
  }
  return result;
}
const northstar = { id: company.id, name: company.name };
const cedar = { id: id(221), name: "Cedar Valley Career Center" };
const brightline = { id: id(222), name: "Brightline Foundation" };
const harbor = { id: id(223), name: "Harbor Learning Network" };
const lakeshore = { id: id(224), name: "Lakeshore Training Institute" };
const who = (
  n: number,
  name: string,
  at: TodayPerson["company"] = null,
): TodayPerson => ({ id: id(n), name, company: at });
const cast = {
  sam: { id: people[0].id, name: people[0].name, company: northstar },
  jordan: { id: people[1].id, name: people[1].name, company: northstar },
  morgan: { id: people[2].id, name: people[2].name, company: null },
  priya: who(201, "Priya Nair", cedar),
  // Stored the way a spreadsheet import writes a name: "Last, First".
  grace: who(202, "Okafor, Grace", brightline),
  marcus: who(203, "Marcus Webb", harbor),
  elena: who(204, "Elena Marsh", lakeshore),
  ravi: who(205, "Ravi Menon", lakeshore),
  daniel: who(206, "Daniel Brooks", harbor),
  tanya: who(207, "Tanya Ruiz", cedar),
  owen: who(208, "Owen Pratt"),
  rosa: who(209, "Rosa Delgado", brightline),
  henry: who(210, "Henry Cole", lakeshore),
  nadia: who(211, "Nadia Karim", cedar),
  victor: who(212, "Victor Alvarez", harbor),
  tomas: who(213, "Tomas Reyes", brightline),
  hana: who(214, "Hana Kobayashi", lakeshore),
};

// Gmail threads, oldest message first, as /api/email/thread/:id returns them.
const me = "You <you@example.com>";
interface Turn {
  from: "me" | "them" | "draft";
  /** When it was sent, an ISO instant. */
  at: string;
  /** Its paragraphs. */
  text: string[];
  cc?: string;
  draftId?: string;
}
function conversationThread(
  threadId: string,
  subject: string,
  them: string,
  turns: Turn[],
): FullMessage[] {
  return turns.map((turn, index) => {
    const mine = turn.from !== "them";
    const plain = turn.text.join(" ");
    return {
      id: `${threadId}-m${index + 1}`,
      threadId,
      ...(turn.draftId ? { draftId: turn.draftId } : {}),
      from: mine ? me : them,
      to: mine ? them : me,
      cc: turn.cc ?? "",
      subject: index === 0 ? subject : `Re: ${subject}`,
      // Gmail's snippet is the opening of the plain text.
      snippet:
        plain.length > 190 ? plain.slice(0, 190).replace(/\s+\S*$/, "") : plain,
      body: turn.text.map((line) => `<p>${line}</p>`).join(""),
      date: new Date(turn.at).toUTCString(),
      isRead: true,
      labels:
        turn.from === "draft" ? ["DRAFT"] : mine ? ["SENT"] : ["INBOX"],
      attachments: [],
      messageId: `<${threadId}-m${index + 1}@mail.example.com>`,
    };
  });
}
const threads: Record<string, FullMessage[]> = {
  // Replies: Sam wrote last.
  "fixture-thread": conversationThread(
    "fixture-thread",
    "Program outline for our meeting",
    "Sam Rivera <sam@example.org>",
    [
      {
        from: "me",
        at: dayAt(4, 14, 5),
        text: [
          "Hi Sam,",
          "Thanks for the call. Happy to share an outline before we meet.",
        ],
      },
      {
        from: "them",
        at: dayAt(1, 14, 20),
        cc: "Jordan Ellis <jordan@example.org>",
        text: [
          "Hi,",
          "Could you send a program outline and a rough cohort size before our board meets next week? I would like to bring numbers to that meeting.",
          "Thanks,",
          "Sam",
        ],
      },
    ],
  ),
  // Priya wrote last, and a reply waits in the conversation as a Gmail draft.
  "fixture-thread-priya": conversationThread(
    "fixture-thread-priya",
    "Pricing for the spring cohort, the staff trainings, and a second site in Worcester next fall",
    "Priya Nair <priya@example.org>",
    [
      {
        from: "me",
        at: dayAt(6, 15, 10),
        text: [
          "Hi Priya,",
          "Here is the overview of the toolkit we discussed on Monday.",
        ],
      },
      {
        from: "them",
        at: dayAt(2, 13, 45),
        text: [
          "Hi,",
          "Thank you for the overview. Could you send pricing for a spring cohort of about 40 seats? We would also like to know how many staff trainings are included.",
          "Priya",
        ],
      },
      {
        from: "draft",
        draftId: "draft-priya",
        at: dayAt(1, 21, 0),
        text: [
          "Hi Priya,",
          "Pricing for 40 seats is attached, with two staff trainings included.",
        ],
      },
    ],
  ),
  // Grace wrote first, and Arturo wrote last.
  "fixture-thread-grace": conversationThread(
    "fixture-thread-grace",
    "Workshop dates for November",
    "Grace Okafor <grace@example.org>",
    [
      {
        from: "them",
        at: dayAt(6, 15, 30),
        text: [
          "Hello,",
          "Which dates in November could work for the workshop?",
          "Grace",
        ],
      },
      {
        from: "me",
        at: dayAt(4, 16, 0),
        text: [
          "Hi Grace,",
          "Thursday the 12th works for me. I will hold the afternoon and send an invite.",
        ],
      },
    ],
  ),
  // Due today and overdue: Arturo's own message is the newest.
  "fixture-thread-daniel": conversationThread(
    "fixture-thread-daniel",
    "Referral partner program",
    "Daniel Brooks <daniel@example.org>",
    [
      {
        from: "me",
        at: dayAt(9, 15, 0),
        text: [
          "Hi Daniel,",
          "Following our call, here is the one-page summary of the referral program. Let me know if you have any questions.",
        ],
      },
    ],
  ),
  "fixture-thread-elena": conversationThread(
    "fixture-thread-elena",
    "Spring workshop scheduling",
    "Elena Marsh <elena@example.org>",
    [
      {
        from: "them",
        at: dayAt(12, 14, 40),
        cc: "Ravi Menon <ravi@example.org>",
        text: [
          "Hello,",
          "We would like to schedule the spring workshop. What dates work on your side?",
          "Elena",
        ],
      },
      {
        from: "me",
        at: dayAt(7, 15, 5),
        cc: "Ravi Menon <ravi@example.org>",
        text: [
          "Hi Elena,",
          "Thanks for reaching out. I can do the weeks of March 2 or March 9. Does either work for you?",
        ],
      },
    ],
  ),
  // Tomorrow's follow-up, on a date they and Arturo agreed.
  "fixture-thread-owen": conversationThread(
    "fixture-thread-owen",
    "Introduction to the coaching program",
    "Owen Pratt <owen@example.org>",
    [
      {
        from: "me",
        at: dayAt(8, 15, 0),
        text: [
          "Hi Owen,",
          "It was good to meet you. I am glad to talk through the coaching program whenever suits you.",
        ],
      },
      {
        from: "them",
        at: dayAt(6, 13, 55),
        text: [
          "Hi,",
          "Thanks, this is helpful. I am traveling this week, so could we reconnect once I am back?",
          "Owen",
        ],
      },
    ],
  ),
  // Review suggestions: nobody has said yet whether this one needs an answer.
  "fixture-thread-henry": conversationThread(
    "fixture-thread-henry",
    "Regional university introductions",
    "Henry Cole <henry@example.org>",
    [
      {
        from: "them",
        at: dayAt(3, 15, 40),
        text: [
          "Hi,",
          "Following up on the introductions we discussed. Would a short call this week work? I can share a few names beforehand.",
          "Henry",
        ],
      },
    ],
  ),
};
/** What the summary route returns for a message: no body. */
const summaryOf = ({
  id: messageId,
  threadId,
  draftId,
  from,
  to,
  subject,
  snippet,
  date,
  isRead,
  labels,
}: FullMessage): InboxMessage => ({
  id: messageId,
  threadId,
  ...(draftId ? { draftId } : {}),
  from,
  to,
  subject,
  snippet,
  date,
  isRead,
  labels,
});
/** When the newest message that isn't a draft arrived. */
const lastMessageAt = (threadId: string) =>
  new Date(
    threads[threadId].filter((m) => !m.labels?.includes("DRAFT")).at(-1)!.date,
  ).toISOString();

// The rows the server builds, in the order Today lists them.
/** A conversation row with what every one of them carries. */
function conversationRow(
  n: number,
  patch: Partial<TodayRow> &
    Pick<TodayRow, "title" | "bucket" | "state" | "reason" | "people">,
): TodayRow {
  return {
    id: id(240 + n),
    kind: "conversation",
    channel: "email",
    due_on: null,
    nudge_number: 0,
    not_sorted: false,
    draft_ids: [],
    deal_id: null,
    replied_at: null,
    replied_another_way: false,
    reply_saved: false,
    ...patch,
  };
}
/** An email conversation: its Gmail thread gives it an id and a last message. */
const emailRow = (
  n: number,
  threadId: string,
  patch: Parameters<typeof conversationRow>[1],
) =>
  conversationRow(n, {
    external_id: threadId,
    last_message_at: lastMessageAt(threadId),
    // Theirs, as the server sends it: with no reach-out of his since, the
    // last word is theirs and the card offers No action needed.
    last_inbound_at: lastMessageAt(threadId),
    ...patch,
  });
const owed = {
  bucket: "your_move",
  state: "your_move",
  due_on: todayDay,
  reason: "A human reply needs your response",
  // What one more reply would get: the first follow-up, four business days on.
  reminder_if_replied: businessDays(todayDay, 4),
} as const;
const repliesRows = [
  emailRow(1, "fixture-thread", {
    ...owed,
    title: "Program outline for our meeting",
    people: [cast.sam],
    deal_id: deals[0].id,
  }),
  emailRow(2, "fixture-thread-priya", {
    ...owed,
    // Long enough to wrap: it wraps beside its icon, before the chip.
    title: "Pricing for the spring cohort, the staff trainings, and a second site in Worcester next fall",
    people: [cast.priya],
    draft_ids: ["draft-priya"],
  }),
  // Arturo wrote last here, so the words box starts "You:".
  emailRow(3, "fixture-thread-grace", {
    ...owed,
    title: "Workshop dates for November",
    people: [cast.grace],
  }),
  // Motion can't send LinkedIn messages: no thread, no reply box.
  conversationRow(4, {
    ...owed,
    title: "Marcus Webb",
    people: [cast.marcus],
    channel: "linkedin",
    external_id: "fixture-linkedin-marcus",
    last_message_at: dayAt(3, 16, 40),
  }),
];
const dueRows: TodayRow[] = [
  // Overdue: due three business days ago, so the card says the day, not "today".
  emailRow(5, "fixture-thread-daniel", {
    title: "Referral partner program",
    people: [cast.daniel],
    bucket: "follow_up",
    state: "waiting",
    due_on: businessDaysBefore(todayDay, 3),
    reason: "Follow-up 1 of 3",
    replied_at: dayAt(9, 15, 0),
    reminder_if_replied: businessDays(todayDay, 7),
  }),
  // Due today, to two people at once.
  emailRow(6, "fixture-thread-elena", {
    title: "Spring workshop scheduling",
    people: [cast.elena, cast.ravi],
    bucket: "follow_up",
    state: "waiting",
    due_on: todayDay,
    nudge_number: 1,
    reason: "Follow-up 2 of 3",
    replied_at: dayAt(7, 15, 5),
    reminder_if_replied: businessDays(todayDay, 14),
  }),
  // A meeting from yesterday, due for a recap today.
  {
    id: id(247),
    kind: "meeting",
    title: "Pilot planning conversation",
    people: [cast.tanya],
    state: "waiting",
    bucket: "follow_up",
    due_on: todayDay,
    nudge_number: 0,
    reason: "Suggested meeting recap",
    meeting: { starts_at: dayAt(1, 18, 0), ends_at: dayAt(1, 19, 0) },
    context: {
      elapsed: `Meeting on ${addDays(todayDay, -1)}`,
      summary: null,
      why: "Suggested from your calendar. Review the meeting before deciding whether a recap is useful; no outstanding commitment has been confirmed.",
    },
  },
];
/** A line of Upcoming's "Scheduled next": a conversation with a date ahead,
 * "scheduled" unless it says otherwise. */
const scheduledRow = (
  n: number,
  inBusinessDays: number,
  patch: Partial<TodayRow> &
    Pick<TodayRow, "title" | "bucket" | "reason" | "people">,
) =>
  conversationRow(n, {
    state: "scheduled",
    due_on: businessDays(todayDay, inBusinessDays),
    external_id: `fixture-scheduled-${n}`,
    ...patch,
  });
/** The meeting Sam's conversations wait on, as the server reads it. */
const planningMeeting: UpcomingMeeting = {
  id: id(230),
  title: "Pilot planning with Northstar",
  starts_at: `${businessDays(todayDay, 2)}T14:30:00.000Z`,
  ends_at: `${businessDays(todayDay, 2)}T15:30:00.000Z`,
  people: [cast.sam],
};
const upcomingRows: TodayRow[] = [
  // The next business day's follow-up is a card, the rest are lines.
  emailRow(8, "fixture-thread-owen", {
    title: "Introduction to the coaching program",
    people: [cast.owen],
    bucket: "coming_up",
    state: "scheduled",
    due_on: nextDay,
    reason: "Agreed follow-up date",
  }),
  // Three of Sam's conversations wait on the planning meeting: Upcoming
  // lists the meeting once.
  scheduledRow(9, 2, {
    title: "Pilot planning conversation",
    people: [cast.sam],
    bucket: "coming_up",
    reason: "Meeting scheduled",
    meeting_id: planningMeeting.id,
  }),
  scheduledRow(21, 2, {
    title: "Program outline for our meeting",
    people: [cast.sam],
    bucket: "coming_up",
    reason: "Meeting scheduled",
    meeting_id: planningMeeting.id,
  }),
  scheduledRow(22, 2, {
    title: "Board timeline",
    people: [cast.sam],
    bucket: "coming_up",
    reason: "Meeting scheduled",
    meeting_id: planningMeeting.id,
  }),
  scheduledRow(10, 3, {
    title: "Partnership check-in",
    people: [cast.jordan],
    bucket: "coming_up",
    state: "waiting",
    reason: "Follow-up 1 of 3",
    replied_at: dayAt(3, 15, 0),
  }),
  scheduledRow(11, 4, {
    title: "Annual planning conversation",
    people: [cast.morgan],
    bucket: "coming_up",
    reason: "Agreed follow-up date",
  }),
  scheduledRow(12, 5, {
    title: "Intro to our training team",
    people: [cast.rosa],
    bucket: "coming_up",
    reason: "Away until this date",
  }),
  scheduledRow(13, 6, {
    title: "Board update",
    people: [cast.victor],
    bucket: "coming_up",
    reason: "Snoozed",
  }),
  scheduledRow(14, 7, {
    title: "Spring cohort scheduling",
    people: [cast.nadia],
    bucket: "coming_up",
    state: "waiting",
    nudge_number: 1,
    reason: "Follow-up 2 of 3",
    replied_at: dayAt(5, 15, 0),
  }),
  scheduledRow(15, 8, {
    title: "Workshop proposal",
    people: [cast.tomas],
    bucket: "coming_up",
    state: "waiting",
    nudge_number: 2,
    reason: "Follow-up 3 of 3",
    replied_at: dayAt(9, 15, 0),
  }),
];
// Past the next 14 days: Upcoming offers these as "Later scheduled".
const laterRows: TodayRow[] = [
  scheduledRow(16, 15, {
    title: "Spring planning",
    people: [cast.jordan],
    bucket: "coming_up",
    reason: "Follow-up scheduled",
  }),
  scheduledRow(17, 20, {
    title: "Foundation grant timeline",
    people: [cast.morgan],
    bucket: "coming_up",
    reason: "Agreed follow-up date",
  }),
  scheduledRow(18, 30, {
    title: "Pilot results review",
    people: [cast.sam],
    bucket: "coming_up",
    reason: "Snoozed",
  }),
];
// Review suggestions: conversations nobody has sorted yet.
const unsortedRows: TodayRow[] = [
  emailRow(19, "fixture-thread-henry", {
    title: "Regional university introductions",
    people: [cast.henry],
    bucket: "needs_review",
    state: "needs_review",
    not_sorted: true,
    reason: "Response needed has not been confirmed",
    activity_at: dayAt(3, 15, 40),
  }),
  conversationRow(20, {
    title: "Hana Kobayashi",
    people: [cast.hana],
    bucket: "needs_review",
    state: "needs_review",
    not_sorted: true,
    reason: "Response needed has not been confirmed",
    channel: "linkedin",
    external_id: "fixture-linkedin-hana",
    last_message_at: dayAt(5, 16, 5),
    activity_at: dayAt(5, 16, 5),
  }),
];
// Start a conversation: people and organisations not contacted yet.
const startRows: TodayRow[] = [
  {
    id: id(231),
    kind: "person",
    title: "Lena Fischer",
    state: "none",
    bucket: null,
    due_on: null,
    nudge_number: 0,
    reason: "Not contacted yet",
    priority: "top10",
    draft_ids: ["draft-lena"],
  },
  {
    id: id(232),
    kind: "person",
    title: "Kofi Mensah",
    state: "none",
    bucket: null,
    due_on: null,
    nudge_number: 0,
    reason: "Not contacted yet",
    priority: "high",
    draft_ids: [],
  },
  {
    id: id(233),
    kind: "company",
    title: "Riverbend Community College",
    state: "none",
    bucket: null,
    due_on: null,
    nudge_number: 0,
    reason: "Not contacted yet",
    priority: null,
    draft_ids: [],
  },
];
const todayRows: TodayRow[] = [
  ...repliesRows,
  ...dueRows,
  ...upcomingRows,
  ...laterRows,
  ...unsortedRows,
  ...startRows,
];
// One question under "Needs a look", beside the unsorted conversations.
const reviewItems = [
  {
    id: "review-1",
    kind: "identity_match",
    payload: {
      reason: "name_only",
      name: "J. Ellis",
      identities: [{ kind: "email", value: "j.ellis@example.org" }],
      candidate_ids: [people[1].id],
    },
    deleted_people: null,
  },
];
/** Today's lines as the server pages and counts them: each meeting ahead once. */
const todayLines = foldUpcomingMeetings(
  todayRows,
  new Map([[planningMeeting.id, planningMeeting]]),
);
/** What the server answers for Today, by the rules of pageOf: Upcoming lists
 * the next 14 days and counts "later" dates apart. */
function todayPage(
  input: { bucket?: string | null; offset?: number; later?: boolean } = {},
) {
  const horizon = addDays(todayDay, 14);
  const later = todayLines.filter(
    (r) => r.bucket === "coming_up" && r.due_on! > horizon,
  );
  const rows = todayLines.filter(
    (r) => r.bucket !== "coming_up" || r.due_on! <= horizon,
  );
  const counts: Record<string, number> = {
    your_move: 0,
    follow_up: 0,
    coming_up: 0,
    needs_review: 0,
    not_contacted: 0,
  };
  for (const r of rows) counts[r.bucket ?? "not_contacted"]++;
  const selected = input.bucket
    ? (input.later && input.bucket === "coming_up" ? later : rows).filter(
        (r) => (r.bucket ?? "not_contacted") === input.bucket,
      )
    : rows;
  const offset = Math.max(0, input.offset ?? 0);
  return {
    items: selected.slice(offset, offset + 50),
    total: selected.length,
    counts,
    laterCount: later.length,
    nextOffset: offset + 50 < selected.length ? offset + 50 : null,
  };
}
/** Today's note about sync: nothing, except on the screen that shows it. */
let previewSync: { note: string | null; action: string | null } = {
  note: null,
  action: null,
};
/** Every bucket's first page from one computation, as the Today screen asks. */
function todayOverview() {
  return {
    buckets: Object.fromEntries(
      ["your_move", "follow_up", "coming_up", "needs_review", "not_contacted"].map(
        (bucket) => [bucket, todayPage({ bucket })],
      ),
    ),
    counts: todayPage().counts,
    // Upcoming's cards, wherever they fall in its pages, as the server lists them.
    next_day: {
      day: nextDay,
      items: todayRows
        .filter((r) => r.bucket === "coming_up" && isNextDayCard(r, nextDay))
        .slice(0, 50),
    },
    synced_at: syncedAt,
    sync: previewSync,
  };
}
// Gmail's labels, for Move to folder: Inbox and the account's own are folders.
const gmailLabels = [
  { id: "INBOX", name: "INBOX", type: "system" },
  { id: "SENT", name: "SENT", type: "system" },
  { id: "DRAFT", name: "DRAFT", type: "system" },
  { id: "Label_11", name: "Partnerships", type: "user" },
  { id: "Label_12", name: "Clients", type: "user" },
  { id: "Label_13", name: "Waiting on a reply", type: "user" },
];
const activity = [
  {
    id: "message:1",
    kind: "email",
    at: "2026-10-06T12:00:00Z",
    title: "Program outline for our meeting",
    body: "Sam asked for an outline and a rough cohort size.",
    external_id: "fixture",
    conversation_id: repliesRows[0].id,
    people: [people[0]],
  },
  {
    id: "activity:2",
    kind: "call",
    at: "2026-10-05T12:00:00Z",
    title: "call",
    body: "Discussed program goals and how staff could support participants.",
    external_id: null,
    conversation_id: null,
    people: [people[0], people[1]],
  },
  {
    id: "stage:3",
    kind: "stage",
    at: "2026-10-04T12:00:00Z",
    title: deals[0].name,
    body: "Exploring → Meeting · Moved by AI: Agreed to discuss the pilot.",
    external_id: null,
    conversation_id: repliesRows[0].id,
    people: [people[0]],
  },
];
const status = {
  config: {
    sync_enabled: true,
    test_drive_done_at: "2026-10-07T12:00:00.000Z",
    ai_enabled: true,
    proactive_enabled: false,
    rhythm_days: [4, 7, 14],
    gone_quiet_days: 90,
    backfill_months: 12,
    ai_daily_limit: 3000,
    ai_daily_budget_usd: "1",
    ai_max_input_tokens: 8192,
    ai_max_output_tokens: 2048,
    ai_model: "gpt-6-luna",
    stages,
  },
  // One added in Settings, and one Spam on a Today card also blocked.
  excluded: [
    { kind: "domain", value: "leadflow.example", blocked: false },
    { kind: "email", value: "deirdre@example.pro", blocked: true },
  ],
  usage: {
    attempts: 0,
    unmeasured: 0,
    measured_usd: 0,
    reserved_usd: 0,
    input_tokens: "0",
    output_tokens: "0",
  },
  testDrive: null,
  sync: {
    state: {
      gmail_last_sync_at: syncedAt,
      gmail_retry_after: null,
      calendar_last_sync_at: null,
      backfill_status: "done",
      last_error: "403",
      last_run_at: syncedAt,
    },
    queue: [],
    channels: [{ channel: "email", count: 184 }],
    health: {
      note: "Meetings aren't syncing: Google refused access. Email is still coming in.",
      action: "open_settings",
    },
    steps: [
      { step: "gmail", label: "Email", text: "Synced 8 min ago", trouble: false },
      {
        step: "calendar",
        label: "Meetings",
        text: "Not working since 9:10 AM: Google refused access",
        trouble: true,
      },
      { step: "drafts", label: "Gmail drafts", text: "Checked 21 min ago", trouble: false },
      { step: "sorting", label: "AI sorting", text: "Sorted 3 in the last run", trouble: false },
    ],
  },
};
function response(path: string) {
  const url = new URL(path, "https://fixture.test"),
    parts = url.pathname.replace("/api/crm/", "").split("/");
  // Gmail, which Today's cards read their email from, and Move to folder.
  const thread = /^\/api\/email\/thread\/([^/]+)$/.exec(url.pathname);
  if (thread) {
    const messages = threads[decodeURIComponent(thread[1])] ?? [];
    return url.searchParams.get("view") === "summary"
      ? messages.map(summaryOf)
      : messages;
  }
  if (url.pathname === "/api/email/labels") return gmailLabels;
  if (url.pathname === "/api/email/outbox") return [];
  const page = (items: unknown[]) => ({
    items,
    total: items.length,
    nextCursor: null,
  });
  if (parts[0] === "settings") return status;
  if (parts.join("/") === "wave/status")
    return {
      connected: true,
      checkedAt: "2026-10-17T14:42:00.000Z",
      business: { id: "business-demo", name: "Example Studio" },
      businesses: [{ id: "business-demo", name: "Example Studio" }],
      error: null,
    };
  if (parts[0] === "records") {
    const kind = parts[1],
      rows =
        kind === "people"
          ? people
          : kind === "companies"
            ? [company]
            : [...deals, ongoingDeal, personDeal];
    if (parts[2]) {
      const row = rows.find((r) => r.id === parts[2]);
      return {
        ...row,
        // A deal with no company names its own people.
        people: row && "people" in row ? row.people : people,
        deals,
        followUps: todayRows.filter((r) => r.bucket === "your_move"),
        stageEvents: [
          {
            id: "event-demo",
            from_stage: "exploring",
            to_stage: "meeting",
            changed_by: "ai",
            reason: "Agreed to discuss the pilot",
            undone_at: null,
            created_at: "2026-10-04T12:00:00Z",
          },
        ],
      };
    }
    return page(rows);
  }
  // Spam on Priya's card: she wrote, and two others at her firm are in the CRM.
  if (parts[0] === "never-track" && parts[1] === "conversation")
    return {
      people: [
        {
          id: id(201),
          name: "Priya Nair",
          emails: ["priya@example.org"],
          wrote: true,
        },
      ],
      domains: [{ domain: "example.org", others: 2 }],
    };
  if (parts[0] === "today")
    return url.searchParams.get("view") === "overview"
      ? todayOverview()
      : todayPage({
          bucket: url.searchParams.get("bucket"),
          offset: Number(url.searchParams.get("offset") ?? 0),
          later: url.searchParams.get("later") === "true",
        });
  if (parts[0] === "deals" && parts[2] === "billing") return ongoingBilling;
  // Add to pipeline on an email from someone at no company.
  if (parts.join("/") === "pipeline/email")
    return {
      deal: null,
      people: [{ email: "talia@example.com", person_id: null, name: null }],
      company: null,
      domain: null,
      open_deals: [],
      person_deals: [],
      stages: stages.filter((s) => s.kind === "open" || s.kind === "won"),
    };
  if (parts[0] === "board")
    return {
      stages,
      deals: [...deals, ongoingDeal, personDeal],
      totals: [
        ...boardTotals,
        // An ongoing deal has no value, so its stage adds 0.
        {
          stage: ongoingDeal.stage,
          currency: "USD",
          count: 1,
          value_cents: "0",
        },
      ],
      ongoing: 1,
      billing: {
        [ongoingDeal.id]: { summary: ongoingBilling.summary, linked: true },
      },
    };
  if (parts[0] === "activity")
    return page(
      url.searchParams.get("period") === "upcoming"
        ? [
            {
              id: "meeting:1",
              kind: "meeting",
              at: "2026-10-09T15:00:00Z",
              title: "Pilot planning conversation",
              body: null,
              people: [people[0]],
            },
            {
              id: "meeting:2",
              kind: "meeting",
              at: "2026-10-16T15:00:00Z",
              title: "Pilot planning conversation",
              body: null,
              people: [people[0]],
            },
            {
              id: "meeting:3",
              kind: "meeting",
              at: "2026-10-23T15:00:00Z",
              title: "Pilot planning conversation",
              body: null,
              people: [people[0]],
            },
          ]
        : activity,
    );
  if (parts[0] === "reviews") return page(reviewItems);
  if (parts[0] === "duplicates") return { people: [], companies: [] };
  if (parts[0] === "templates")
    return [
      {
        id: id(60),
        name: "First conversation",
        subject: "A conversation with {{company}}",
        body: "Hi {{first_name}},\n\nI wanted to introduce Amaru.\n\n{{your_name}}",
      },
    ];
  if (parts[0] === "meetings")
    return [
      {
        id: id(42),
        title: "Pilot planning conversation",
        starts_at: "2026-10-12T15:00:00Z",
        prep_summary:
          "Sam wants to discuss the pilot scope. Confirm cohort size, timing, and staff involvement.",
      },
    ];
  if (parts[0] === "fireflies" || parts[0] === "jobs") return [];
  return page([]);
}
it("renders every CRM screen and record bubble with synthetic data only", async () => {
  mkdirSync(out, { recursive: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init?: RequestInit) => {
      // Add person, typing a Sam Rivera: Motion asks if it's the one it has.
      if (init?.method === "POST" && String(url) === "/api/crm/records/people")
        return Response.json({
          status: "same_name",
          person: {
            id: people[0].id,
            name: people[0].name,
            hidden: false,
            company_name: company.name,
            email: "sam@example.org",
          },
        });
      // A reply sent from Today waits its minute in Outbox.
      const body =
        init?.method === "POST" && String(url) === "/api/email/outbox"
          ? {
              id: "fixture-outbox",
              to: "Sam Rivera <sam@example.org>",
              cc: null,
              subject: "Re: Program outline for our meeting",
              attachments: [],
              status: "queued",
              threadId: "fixture-thread",
              sendAt: new Date(Date.now() + 42_000).toISOString(),
              attempts: 0,
              lastError: null,
              nextRetryAt: null,
              sentAt: null,
              createdAt: new Date(Date.now() - 18_000).toISOString(),
              updatedAt: new Date().toISOString(),
            }
          : response(String(url));
      return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  // The screens reached from the CRM's own tabs, in order.
  const names = [
    "Today",
    "People",
    "Companies",
    "Deals",
    "Activity",
    "Settings",
  ];
  // The Today screens, each saved light and dark; the other screens, light.
  const todayPages: Array<[file: string, label: string]> = [
    ["today", "Replies"],
    ["today-sync", "Sync note"],
    ["today-due", "Due today"],
    ["today-upcoming", "Upcoming"],
    ["today-upcoming-all", "Upcoming, all dates"],
    ["today-email", "Show email"],
    ["today-move", "Move to folder"],
    ["today-spam", "Spam"],
    ["today-spam-kept", "Spam, tick off"],
    ["today-side", "Side column"],
    ["today-reply", "Reply box"],
    ["today-sending", "Sending"],
    ["meeting", "Meeting"],
  ];
  const otherPages: Array<[file: string, label: string]> = [
    ["people", "People"],
    ["companies", "Companies"],
    ["deals", "Deals"],
    ["activity", "Activity"],
    ["settings", "Settings"],
    ["record", "Record"],
    ["ongoing-deal", "Ongoing deal"],
    ["person-deal", "Person deal"],
    ["add-to-pipeline", "Add to pipeline"],
  ];
  const link = ([file, label]: [string, string]) =>
    `<a href="/${file}.html">${label}</a>`;
  // One line, scrolling sideways on a phone, so it never changes the frame's height.
  const note = `<div class="preview-note"><b>Synthetic fixture</b><span>Today</span>${todayPages.map(link).join("")}<span>Dark</span>${todayPages.map(([file, label]) => link([`${file}-dark`, label])).join("")}<span>CRM</span>${otherPages.map(link).join("")}</div>`;
  // The app loads these through next/font; the page takes them from Google.
  const fonts =
    "https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&amp;family=DM+Sans:wght@400;500;600&amp;family=Geist+Mono:wght@400;500&amp;family=Newsreader:ital,wght@0,300;0,400;0,500;0,600;1,300;1,400;1,500;1,600&amp;display=swap";
  const pageStyle =
    ':root{--font-inter:"Inter";--font-dm-sans:"DM Sans";--font-geist-mono:"Geist Mono";--font-newsreader:"Newsreader"}' +
    "html,body{margin:0;height:100%;}body{font-family:Inter,Arial,sans-serif}" +
    ".preview-note{display:flex;align-items:center;gap:15px;box-sizing:border-box;height:34px;padding:0 20px;overflow-x:auto;white-space:nowrap;font-size:12px;background:#fff6db;color:#5d4b10}" +
    ".preview-note a{text-decoration:underline}.preview-note span{font-weight:600;opacity:.7}" +
    "#preview-shell{height:calc(100dvh - 34px)}.crm-record-link{cursor:pointer}";
  const frame = (body: string, title: string, dark: boolean) =>
    `<!doctype html><html${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Motion CRM · Synthetic ${title}</title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${fonts}"><link rel="stylesheet" href="/styles.css"><style>${pageStyle}</style></head><body>${note}<div id="preview-shell"><div class="motion-app" style="height:calc(100dvh - 34px);display:block">${body}</div></div></body></html>`;
  /** Writes the screen as it is now to `<name>.html`; with `dark`, also to
   * `<name>-dark.html`, the same page with `class="dark"` on <html>. */
  const save = (name: string, { dark = false } = {}) => {
    document.querySelectorAll("select").forEach((select) => {
      Array.from(select.options).forEach((option) =>
        option.toggleAttribute("selected", option.selected),
      );
    });
    document.querySelectorAll("input").forEach((input) => {
      input.setAttribute("value", input.value);
      input.toggleAttribute("checked", input.checked);
    });
    document.querySelectorAll("textarea").forEach((input) => {
      input.textContent = input.value;
    });
    const body = document.body.innerHTML;
    writeFileSync(join(out, `${name}.html`), frame(body, name, false));
    if (dark)
      writeFileSync(join(out, `${name}-dark.html`), frame(body, name, true));
  };
  const saveToday = (name: string) => save(name, { dark: true });

  render(
    <CrmProvider>
      <CrmApp />
    </CrmProvider>,
  );
  // Gmail's previews arrive two at a time: wait until every card has its words.
  await screen.findByText("Synced 8 min ago");
  for (const words of [
    /bring numbers to that meeting/,
    /Could you send pricing for a spring cohort/,
    /Thursday the 12th works for me/,
    /one-page summary of the referral program/,
    /weeks of March 2 or March 9/,
    /could we reconnect once I am back/,
  ])
    await screen.findByText(words, {}, { timeout: 5000 });
  await screen.findByText("Draft ready");
  /** A queue's tab, by the words before its count. */
  const tab = (name: string) =>
    screen.getByRole("button", { name: new RegExp(`^${name}`) });
  /** The card that names this person, in the queue on screen. */
  const cardOf = (name: string, scope: HTMLElement) =>
    within(scope).getAllByText(name)[0].closest("article") as HTMLElement;
  const inReplies = screen.getByRole("region", { name: "Replies" });
  const first = cardOf("Sam Rivera", inReplies);
  saveToday("today");

  // Sync needs attention: Google signed Motion out. The note sits under the
  // heading, and the synced dot turns amber.
  previewSync = {
    note: "Google signed Motion out, so new email and meetings aren't reaching the CRM. Reconnect Google, and sync picks up again within five minutes.",
    action: "reconnect_google",
  };
  window.dispatchEvent(new Event("focus"));
  await screen.findByText(/^Google signed Motion out/);
  saveToday("today-sync");
  previewSync = { note: null, action: null };
  window.dispatchEvent(new Event("focus"));
  await waitFor(() =>
    expect(document.querySelector(".crm-sync-note")).toBeNull(),
  );

  // Show email: the whole conversation, in place of their words.
  fireEvent.click(within(first).getByRole("button", { name: "Show email" }));
  await screen.findByText(/I would like to bring numbers to that meeting/);
  saveToday("today-email");
  fireEvent.click(within(first).getByRole("button", { name: "Hide email" }));

  // Move to folder, on the card with a draft waiting.
  const second = cardOf("Priya Nair", inReplies);
  fireEvent.click(
    within(second).getByRole("button", { name: "Move to folder" }),
  );
  const move = await screen.findByRole("dialog", { name: "Move to folder" });
  await within(move).findByText("Clients");
  saveToday("today-move");
  fireEvent.click(within(move).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // Spam, on the same card: who the CRM would never add again, and the tick
  // that also blocks them and moves the email to Gmail's Spam. Then with the
  // tick off, where the email stays in Gmail.
  fireEvent.click(within(second).getByRole("button", { name: "Spam" }));
  const spam = await screen.findByRole("dialog", { name: "Mark as spam?" });
  await within(spam).findByText("Everyone at example.org");
  saveToday("today-spam");
  fireEvent.click(
    within(spam).getByRole("checkbox", {
      name: "Move this email to Gmail's Spam and block them",
    }),
  );
  await within(spam).findByText(/^The email stays in Gmail\./);
  saveToday("today-spam-kept");
  fireEvent.click(within(spam).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // The side column, both groups open, and folded again.
  const side = screen.getByRole("complementary", { name: "Other work" });
  const sideSummaries = ["Review suggestions", "Start a conversation"].map(
    (name) => within(side).getByText(name).closest("summary")!,
  );
  sideSummaries.forEach((summary) => fireEvent.click(summary));
  await within(side).findByText("Who is J. Ellis?");
  await within(side).findByText("Lena Fischer");
  await within(side).findByText(/Following up on the introductions we discussed/);
  saveToday("today-side");
  sideSummaries.forEach((summary) => fireEvent.click(summary));
  await waitFor(() =>
    expect(side.querySelectorAll("details[open]").length).toBe(0),
  );

  // The other queues.
  fireEvent.click(tab("Due today"));
  await screen.findByRole("region", { name: "Follow-ups due today" });
  saveToday("today-due");
  fireEvent.click(tab("Upcoming"));
  // "Tomorrow's follow-up", or "Monday's" on a Friday or a Saturday.
  await waitFor(() =>
    expect(document.querySelector(".crm-next-day")).not.toBeNull(),
  );
  saveToday("today-upcoming");
  // Every date in the next 14 days, then the later ones.
  const scheduled = document.querySelector<HTMLElement>(".crm-scheduled")!;
  fireEvent.click(
    within(scheduled).getByRole("button", { name: "2 more in the next 14 days" }),
  );
  fireEvent.click(
    within(scheduled).getByRole("button", { name: "Later scheduled · 3" }),
  );
  await within(scheduled).findByText(/Pilot results review/);
  saveToday("today-upcoming-all");
  fireEvent.click(
    within(scheduled).getByRole("button", { name: "Hide later dates" }),
  );
  fireEvent.click(within(scheduled).getByRole("button", { name: "Show fewer" }));

  // A meeting recap's View meeting, from Due today.
  fireEvent.click(tab("Due today"));
  fireEvent.click(await screen.findByRole("button", { name: "View meeting" }));
  await screen.findByRole("dialog", { name: "Pilot planning conversation" });
  saveToday("meeting");
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // The Email screen's reply box, on the first reply.
  fireEvent.click(tab("Replies"));
  fireEvent.click(within(first).getByRole("button", { name: "Reply" }));
  const editor = await waitFor(() => {
    const found = first.querySelector<HTMLElement>(
      '.crm-today-reply .read-reply-card [contenteditable="true"]',
    );
    if (!found) throw new Error("Reply box not ready");
    return found;
  });
  editor.innerHTML =
    "<p>Hi Sam,</p><p>Here is the program outline. For a first cohort we suggest 20 to 30 people.</p>";
  fireEvent.input(editor);
  fireEvent.blur(editor);
  await waitFor(() =>
    expect(
      (within(first).getByRole("button", { name: "Send" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  saveToday("today-reply");
  // Send: the card waits on Sam, and the reply waits its minute in Outbox.
  fireEvent.click(within(first).getByRole("button", { name: "Send" }));
  await within(first).findByText(/^Sending in \d:\d\d$/);
  await within(first).findByRole("button", { name: "Undo" });
  saveToday("today-sending");
  for (const name of names.slice(1)) {
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() =>
      expect(document.querySelectorAll('[role="alert"]').length).toBe(0),
    );
    await screen.findByRole("heading", {
      name:
        name === "Deals"
          ? "Pipeline"
          : name === "Settings"
            ? "CRM settings"
            : name,
    });
    await waitFor(() =>
      expect(document.body.textContent).not.toContain("Loading"),
    );
    save(name.toLowerCase());
    if (name === "People") {
      // Add person, when someone else already has the name typed.
      fireEvent.click(screen.getByRole("button", { name: "Add person" }));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Sam Rivera" },
      });
      fireEvent.change(screen.getByLabelText("Email"), {
        target: { value: "sam.rivera@newco.org" },
      });
      fireEvent.change(screen.getByLabelText("Notes"), {
        target: { value: "Met at the workforce summit" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await screen.findByRole("button", { name: "Same person" });
      save("add-person");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Discard it" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    if (name === "Activity") {
      fireEvent.click(
        screen.getByRole("button", { name: "Upcoming meetings" }),
      );
      await screen.findByRole("heading", { name: "Upcoming meetings (3)" });
      save("activity-upcoming");
    }
    if (name === "Deals") {
      // An ongoing deal's page: rates, work to bill and the invoices from Wave.
      fireEvent.click(
        screen.getByRole("button", { name: "Coaching partnership" }),
      );
      await screen.findByText("$1,200 still owed · 1 overdue");
      await waitFor(() =>
        expect(document.body.textContent).not.toContain("Loading"),
      );
      save("ongoing-deal");
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // A deal with a person and no company says who it's with.
      fireEvent.click(screen.getByRole("button", { name: "Career coaching" }));
      await screen.findByRole("heading", { name: "Career coaching" });
      await waitFor(() =>
        expect(document.body.textContent).not.toContain("Loading"),
      );
      save("person-deal");
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // The Company box offering to add a company Motion doesn't have yet.
      fireEvent.click(screen.getByRole("button", { name: "Add deal" }));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Youth career coaching" },
      });
      fireEvent.change(
        await screen.findByRole("combobox", { name: "Company" }),
        { target: { value: "Northstar Workforce Alliance | Youth Pilot" } },
      );
      await screen.findByRole("option", { name: /^Add “/ });
      save("add-deal");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Discard it" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  }
  fireEvent.click(screen.getByRole("button", { name: "People" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sam Rivera" }));
  await screen.findByRole("heading", { name: "Sam Rivera" });
  await waitFor(() =>
    expect(document.body.textContent).not.toContain("Loading"),
  );
  save("record");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByRole("dialog", { name: "Edit person" });
  save("edit-person");
  cleanup();
  // Add to pipeline on an email from Talia, who writes from a personal address.
  render(
    <CrmProvider>
      <AddToPipeline
        threadId="fixture-thread"
        participants={[{ email: "talia@example.com", name: "Talia Clark" }]}
        place="row"
      />
    </CrmProvider>,
  );
  const add = await screen.findByRole("button", { name: "Add to pipeline" });
  await waitFor(() => expect(add).toHaveProperty("disabled", false));
  fireEvent.click(add);
  await screen.findByRole("dialog", { name: "Add to pipeline" });
  save("add-to-pipeline");
  cleanup();
  vi.unstubAllGlobals();
});
