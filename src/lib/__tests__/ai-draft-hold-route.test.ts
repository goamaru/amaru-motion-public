import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  buildSystemPrompt,
  completeAssistantText,
  createCalendarHold,
  createEmailMeetingDraft,
  decideAutomaticEmailHold,
  emailAsksForMeetingTimes,
  gatherDraftFacts,
  getContactProfile,
  getMeetingTypeProfiles,
  notesAskForMeetingTimes,
  streamAssistantText,
  suggestCalendarHolds,
} = vi.hoisted(() => ({
  buildSystemPrompt: vi.fn(),
  completeAssistantText: vi.fn(),
  createCalendarHold: vi.fn(),
  createEmailMeetingDraft: vi.fn(),
  decideAutomaticEmailHold: vi.fn(),
  emailAsksForMeetingTimes: vi.fn(),
  gatherDraftFacts: vi.fn(),
  getContactProfile: vi.fn(),
  getMeetingTypeProfiles: vi.fn(),
  notesAskForMeetingTimes: vi.fn(),
  streamAssistantText: vi.fn(),
  suggestCalendarHolds: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({
  requireAuth: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/assistant-provider", () => ({
  completeAssistantText,
  streamAssistantText,
}));
vi.mock("@/lib/ai-email-hold", () => ({ decideAutomaticEmailHold }));
vi.mock("@/lib/email-meeting-draft", () => ({ createEmailMeetingDraft }));
vi.mock("@/lib/email-scheduling-intent", () => ({ emailAsksForMeetingTimes, notesAskForMeetingTimes }));
vi.mock("@/lib/draft-prompt", async (importOriginal) => ({
  asksForBookingLink: (await importOriginal<typeof import("@/lib/draft-prompt")>()).asksForBookingLink,
  DRAFT_TEMPERATURE: 0.6,
  buildSystemPrompt,
  gatherDraftFacts,
  normalizeInstructionMode: (value: unknown) =>
    value === "polish" || value === "boss_test" || value === "notes" || value === "thread" ? value : "brief",
}));
vi.mock("@/lib/meeting-types", async (importOriginal) => ({
  getMeetingTypeProfiles,
  selectMeetingTypeByKeywords: (await importOriginal<typeof import("@/lib/meeting-types")>()).selectMeetingTypeByKeywords,
}));
vi.mock("@/lib/hubspot", () => ({ getContactProfile }));
vi.mock("@/lib/hold-suggestions", () => ({
  DEFAULT_BUSINESS_DAY_WINDOW: 5,
  DEFAULT_MIN_LEAD_BUSINESS_DAYS: 3,
  suggestCalendarHolds,
}));
vi.mock("@/lib/hold-manager", () => ({
  createCalendarHold,
  HoldValidationError: class HoldValidationError extends Error {},
}));
// The new writer's switch is off: these are today's path.
vi.mock("@/lib/draft-writer/writer-settings", () => ({
  loadWriterSettings: vi.fn().mockResolvedValue({ enabled: false, effort: "low" }),
}));

import { POST } from "@/app/api/draft/route";
import { runReplay } from "@/lib/draft-replay";
import { MeetingRequestError } from "@/lib/email-meeting-plan";
import { HoldAvailabilityChanged } from "@/lib/hold-availability";

const profile = {
  id: "strategy-meeting",
  name: "Strategy meeting",
  durationMinutes: 60 as const,
  meetingMode: "zoom" as const,
  bookingLink: "https://cal.example.com/strategy",
  keywords: ["strategy", "partnership"],
  isDefault: false,
  enabled: true,
};

const slots = [
  { start: "2026-09-22T14:00:00.000Z", end: "2026-09-22T15:00:00.000Z" },
  { start: "2026-09-23T18:30:00.000Z", end: "2026-09-23T19:30:00.000Z" },
  { start: "2026-09-25T15:00:00.000Z", end: "2026-09-25T16:00:00.000Z" },
];

function request(
  replyingTo: Record<string, unknown> = {},
  context: Record<string, unknown> = {},
  instruction = "Write a reply",
) {
  return new Request("https://motion.test/api/draft", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: instruction,
      context: {
        mode: "reply",
        instructionMode: "brief",
        ...context,
        replyingTo: {
          id: "message-1",
          threadId: "thread-1",
          from: "Maya Rodriguez <maya@example.com>",
          to: "arturo@goamaru.com",
          subject: "Partnership",
          snippet: "Can we meet?",
          body: "Could we schedule a strategy meeting next week?",
          date: "2026-09-13T12:00:00.000Z",
          isRead: true,
          attachments: [],
          ...replyingTo,
        },
      },
    }),
  });
}

beforeEach(() => {
  buildSystemPrompt.mockReset().mockReturnValue("SYSTEM");
  getMeetingTypeProfiles.mockReset().mockResolvedValue([profile]);
  gatherDraftFacts.mockReset().mockResolvedValue({
    today: "Sunday, September 13, 2026",
    timeZone: "America/New_York",
    bookingLink: "",
    availability: [],
    schedulingRequested: false,
  });
  getContactProfile.mockReset().mockResolvedValue({
    found: true,
    contact: {
      firstName: "Maya",
      lastName: "Rodriguez",
      jobTitle: "Partnerships Director",
      company: "Northstar",
      lifecycleStage: "opportunity",
      lastContactedAt: "2026-09-01T14:00:00.000Z",
    },
    company: { id: "company-1", name: "Northstar", domain: "northstar.org" },
    deals: [{ name: "Employer partnership", stage: "evaluation" }],
    recentActivity: [
      {
        type: "email",
        subject: "Pilot scope",
        body: "Maya shared the revised pilot scope.",
        timestamp: "2026-09-01T14:00:00.000Z",
      },
    ],
  });
  decideAutomaticEmailHold.mockReset().mockResolvedValue({
    createHold: true,
    meetingType: profile,
    reason: "Scheduling requested",
  });
  suggestCalendarHolds.mockReset().mockResolvedValue(slots);
  completeAssistantText.mockReset().mockResolvedValue("Hi Maya,\n\nI held three options.");
  createCalendarHold.mockReset().mockResolvedValue({
    id: "hold-1",
    status: "pending",
    proposed_times: slots,
    expires_at: slots[2].end,
  });
  streamAssistantText.mockReset();
  createEmailMeetingDraft.mockReset();
  notesAskForMeetingTimes.mockReset().mockResolvedValue(false);
  emailAsksForMeetingTimes.mockReset().mockResolvedValue(false);
});

/* Notes that may ask for times in their own words. Cheryl asked for "a couple of options in November", and Arturo
   typed that he needed it to book him some in-person lunches: the AI reads his notes, never her email, and decides. */
describe("POST /api/draft when the notes may ask for times", () => {
  const offer = { instructionMode: "notes", schedulingMode: "offer" };
  const writes = (text: string) =>
    streamAssistantText.mockResolvedValue(new ReadableStream({ start(controller) { controller.enqueue(text); controller.close(); } }));

  it("holds and offers times when the AI reads the notes as asking for them", async () => {
    notesAskForMeetingTimes.mockResolvedValue(true);
    createEmailMeetingDraft.mockResolvedValue({ draft: "Reply and exact times", hold: { id: "new-hold" } });
    const res = await POST(request({}, offer, "I need it to book me some in-person lunches in November"));

    expect(res.status).toBe(200);
    expect(notesAskForMeetingTimes).toHaveBeenCalledWith("I need it to book me some in-person lunches in November");
    expect(createEmailMeetingDraft).toHaveBeenCalledWith(expect.objectContaining({
      instruction: "I need it to book me some in-person lunches in November",
      recipient: { name: "Maya Rodriguez", email: "maya@example.com" },
    }));
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it("shows the AI his notes and nothing of the email he is answering", async () => {
    writes("Lunch sounds great.");
    await POST(request({ body: "Throw out a couple of options in November." }, offer, "Lunch sounds great"));
    expect(notesAskForMeetingTimes).toHaveBeenCalledTimes(1);
    expect(notesAskForMeetingTimes.mock.calls[0]).toEqual(["Lunch sounds great"]);
  });

  it("writes without times, and holds nothing, when the AI reads them as not asking", async () => {
    writes("Tuesday works. The invite is on its way.");
    const res = await POST(request({}, offer, "Tuesday works, send the invite with the time"));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Tuesday works. The invite is on its way.");
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
    expect(getMeetingTypeProfiles).not.toHaveBeenCalled();
    expect(buildSystemPrompt.mock.calls[0][0]).toMatchObject({ schedulingMode: "manual" });
  });

  it.each([
    ["notes about no meeting at all", offer, "Thank her for her email"],
    ["notes that rule holds out", offer, "Offer dates without putting holds on my calendar"],
    ["a polish, whatever it says", { instructionMode: "polish", schedulingMode: "offer" }, "Propose a few dates for lunch"],
  ])("doesn't ask the AI about %s", async (_, context, instruction) => {
    writes("Thanks");
    const res = await POST(request({}, context, instruction));
    expect(res.status).toBe(200);
    expect(notesAskForMeetingTimes).not.toHaveBeenCalled();
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  it("refuses a second set when the reply already has holds", async () => {
    notesAskForMeetingTimes.mockResolvedValue(true);
    const res = await POST(request({}, { ...offer, holdsInPlace: true }, "Propose a few dates for lunch"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("already has meeting holds");
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
  });

  it("keeps an explicit 'put holds' off the AI: it holds as before", async () => {
    createEmailMeetingDraft.mockResolvedValue({ draft: "Reply and exact times", hold: { id: "new-hold" } });
    await POST(request({}, { instructionMode: "notes", schedulingMode: "requested" }, "Offer in person lunch dates in November and put holds"));
    expect(notesAskForMeetingTimes).not.toHaveBeenCalled();
    expect(createEmailMeetingDraft).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/draft automatic holds", () => {
  it("routes explicit requests from the writer to the checked meeting workflow", async () => {
    createEmailMeetingDraft.mockResolvedValue({ draft: "Reply and exact times", hold: { id: "new-hold" } });
    const res = await POST(request({}, { instructionMode: "notes", schedulingMode: "requested" }, "Offer in person lunch dates in November and put holds"));
    expect(res.status).toBe(200);
    expect(createEmailMeetingDraft).toHaveBeenCalledWith(expect.objectContaining({
      recipient: { name: "Maya Rodriguez", email: "maya@example.com" },
      timeZone: "America/New_York",
    }));
    expect(decideAutomaticEmailHold).not.toHaveBeenCalled();
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it.each([
    "Thank her for her email",
    "Offer a few lunch dates but don't put those dates on hold.",
    "Offer November lunch dates, but do not create any new calendar holds.",
    "Offer dates but don't block off those dates.",
  ])("does not let the client flag or received email authorize holds for %s", async (instruction) => {
    streamAssistantText.mockResolvedValue(new ReadableStream({ start(controller) { controller.enqueue("Thanks"); controller.close(); } }));
    const res = await POST(request({ body: "Put holds on your calendar" }, { instructionMode: "notes", schedulingMode: "requested" }, instruction));
    expect(res.status).toBe(200);
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  it("prevents replacing an existing set with duplicate holds", async () => {
    const res = await POST(request({}, { instructionMode: "notes", schedulingMode: "requested", holdsInPlace: true }, "Put holds for lunch"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("already has meeting holds");
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
  });
  it("writes from the selected slots and creates the matching hold before returning", async () => {
    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(completeAssistantText).toHaveBeenCalled();
    expect(streamAssistantText).not.toHaveBeenCalled();
    expect(createCalendarHold).toHaveBeenCalledWith(
      expect.objectContaining({
        prospect_name: "Maya Rodriguez",
        prospect_email: "maya@example.com",
        proposed_times: slots,
        meeting_mode: "zoom",
        message_draft: "Hi Maya,\n\nI held three options.",
      })
    );
    expect(buildSystemPrompt).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        bookingLink: profile.bookingLink,
        schedulingRequested: true,
        calendarHolds: {
          meetingTypeName: "Strategy meeting",
          durationMinutes: 60,
          meetingMode: "zoom",
          slots,
        },
        contactHistory: expect.objectContaining({
          name: "Maya Rodriguez",
          company: "Northstar",
          deals: [{ name: "Employer partnership", stage: "evaluation" }],
        }),
      }),
      "Write a reply"
    );
    expect(body).toMatchObject({
      draft: "Hi Maya,\n\nI held three options.",
      hold: { id: "hold-1", status: "pending" },
      meetingType: {
        id: "strategy-meeting",
        durationMinutes: 60,
      },
    });
  });

  // His own unanswered follow-up is answered to the people it went to. Taken
  // from its sender, the lookup loaded his own record and the hold was with him.
  it("looks up and holds time with the people the reply goes to, not the sender", async () => {
    const response = await POST(
      request(
        { from: "Arturo Natella <arturo@goamaru.com>", to: "Ana Lopez <ana@example.org>" },
        { recipientHeader: "Ana Lopez <ana@example.org>" }
      )
    );

    expect(response.status).toBe(200);
    expect(getContactProfile).toHaveBeenCalledWith("ana@example.org");
    expect(getContactProfile).not.toHaveBeenCalledWith("arturo@goamaru.com");
    expect(createCalendarHold).toHaveBeenCalledWith(
      expect.objectContaining({
        prospect_name: "Ana Lopez",
        prospect_email: "ana@example.org",
      })
    );
  });

  it("still writes the reply, without times or holds, when three real options are unavailable", async () => {
    suggestCalendarHolds.mockResolvedValue(slots.slice(0, 2));
    streamAssistantText.mockResolvedValue(textStream("Hi Maya, I'll follow up with times."));

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("Hi Maya, I'll follow up with times.");
    expect(noticeOf(response)).toContain("only 2 open days");
    expect(createCalendarHold).not.toHaveBeenCalled();
    const facts = buildSystemPrompt.mock.calls[0][1];
    expect(facts).toMatchObject({ schedulingRequested: true });
    expect(facts).not.toHaveProperty("calendarHolds");
  });

  it("offers a lunch only at lunch times, and says so when too few days fit", async () => {
    decideAutomaticEmailHold.mockResolvedValue({ createHold: true, meetingType: profile, meal: "lunch", reason: "Lunch" });
    suggestCalendarHolds.mockResolvedValue(slots.slice(0, 1));
    streamAssistantText.mockResolvedValue(textStream("Hi Maya, I'll follow up with times."));

    const response = await POST(request());

    expect(suggestCalendarHolds).toHaveBeenCalledWith(
      expect.objectContaining({ startTimes: ["12:00", "12:30", "13:00"] })
    );
    expect(noticeOf(response)).toContain("fit a 60-minute Strategy meeting for lunch at 12:00, 12:30, or 1:00 PM.");
  });

  it("still writes the reply when the meeting type has no booking link", async () => {
    getMeetingTypeProfiles.mockResolvedValue([{ ...profile, bookingLink: "" }]);
    decideAutomaticEmailHold.mockResolvedValue({
      createHold: true,
      meetingType: { ...profile, bookingLink: "" },
      reason: "Scheduling requested",
    });
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,"));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(noticeOf(response)).toContain("booking link");
    expect(suggestCalendarHolds).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  it("still writes the reply when it cannot tell who the holds are for", async () => {
    streamAssistantText.mockResolvedValue(textStream("Hello,"));

    const response = await POST(request({ from: "" }));

    expect(response.status).toBe(200);
    expect(noticeOf(response)).toContain("couldn't tell who");
    expect(suggestCalendarHolds).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  // Deliberate: this draft was written around three specific held times. If
  // the holds cannot be written, returning it would offer times nobody holds.
  it("returns the error, not a draft naming unheld times, when writing the holds fails", async () => {
    createCalendarHold.mockRejectedValue(new Error("Calendar write failed"));

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: "Calendar write failed" });
  });

  it("still writes the reply when the calendar cannot be read", async () => {
    suggestCalendarHolds.mockRejectedValue(new Error("invalid_grant"));
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,"));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(noticeOf(response)).toContain("calendar couldn't be read");
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  it("preserves the normal streaming response when the email does not need holds", async () => {
    decideAutomaticEmailHold.mockResolvedValue({
      createHold: false,
      meetingType: null,
      reason: "No scheduling requested",
    });
    streamAssistantText.mockResolvedValue(
      new ReadableStream<string>({
        start(controller) {
          controller.enqueue("Hi Maya,");
          controller.enqueue(" thanks for the update.");
          controller.close();
        },
      })
    );

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    await expect(response.text()).resolves.toBe(
      "Hi Maya, thanks for the update."
    );
    expect(noticeOf(response)).toBeNull();
    expect(completeAssistantText).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
  });
});

function textStream(text: string): ReadableStream<string> {
  return new ReadableStream<string>({
    start(controller) {
      controller.enqueue(text);
      controller.close();
    },
  });
}

function noticeOf(response: Response): string | null {
  const raw = response.headers.get("X-Motion-Draft-Notice");
  return raw === null ? null : decodeURIComponent(raw);
}

it("keeps writing previews independent of calendar settings and mutations", async () => {
  getMeetingTypeProfiles.mockRejectedValue(new Error("Settings unavailable"));
  streamAssistantText.mockResolvedValue(new ReadableStream({ start(controller) { controller.enqueue("Hi Maya, could we meet next week?"); controller.close(); } }));
  const response = await POST(new Request("https://motion.test/api/draft", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Schedule a meeting next week", context: { mode: "new", instructionMode: "notes", schedulingMode: "manual" } }),
  }));
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("Hi Maya, could we meet next week?");
  expect(getMeetingTypeProfiles).not.toHaveBeenCalled();
  expect(decideAutomaticEmailHold).not.toHaveBeenCalled();
  expect(suggestCalendarHolds).not.toHaveBeenCalled();
  expect(createCalendarHold).not.toHaveBeenCalled();
  expect(streamAssistantText).toHaveBeenCalledOnce();
});

describe("POST /api/draft from the conversation", () => {
  it("accepts an empty instruction and enforces writing-only even without a client scheduling flag", async () => {
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,\n\n[Your availability]."));
    const payload = await request({}, { instructionMode: "thread" }).json();
    payload.message = "";
    const response = await POST(new Request("https://motion.test/api/draft", {
      method: "POST", body: JSON.stringify(payload),
    }));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("[Your availability]");
    expect(buildSystemPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ instructionMode: "thread", schedulingMode: "manual", replyingTo: payload.context.replyingTo }),
      expect.any(Object), expect.stringContaining("Draft a reply to the selected email")
    );
    expect(streamAssistantText.mock.calls[0][0][1]).toMatchObject({ role: "user", content: expect.stringContaining("unknown answers") });
    expect(getMeetingTypeProfiles).not.toHaveBeenCalled();
    expect(decideAutomaticEmailHold).not.toHaveBeenCalled();
    expect(suggestCalendarHolds).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  it.each([
    { mode: "reply", instructionMode: "thread" },
    { mode: "new", instructionMode: "thread", replyingTo: { body: "Can we meet?" } },
    { mode: "forward", instructionMode: "thread", replyingTo: { body: "Can we meet?" } },
    { mode: "reply", instructionMode: "thread", replyingTo: { body: "<p>&nbsp;</p>" } },
    { mode: "reply", instructionMode: "thread", replyingTo: { body: "My unsent answer", labels: ["DRAFT"] } },
    { mode: "reply", instructionMode: "notes", replyingTo: { body: "Can we meet?" } },
    { mode: "reply", instructionMode: "polish", replyingTo: { body: "Can we meet?" } },
  ])("rejects empty requests without eligible thread mode: %j", async (context) => {
    const response = await POST(new Request("https://motion.test/api/draft", {
      method: "POST", body: JSON.stringify({ message: "", context }),
    }));
    expect(response.status).toBe(400);
    expect(streamAssistantText).not.toHaveBeenCalled();
    expect(gatherDraftFacts).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
  });
});

/* Arturo, Nov 19 2026: "Could you suggest some times after Thanksgiving for us all to have an hour Zoom?" He chose
   Write with AI on an empty reply, and the draft said "I'm available [your available times]". An empty box answers
   the email he chose: when that email asks him for times, Motion holds and offers them, as for notes that ask. */
describe("POST /api/draft from an empty box when the email asks for times", () => {
  const firstDraft = { instructionMode: "thread", schedulingMode: "offer" };
  const send = (replyingTo: Record<string, unknown> = {}, context: Record<string, unknown> = firstDraft) =>
    POST(request(replyingTo, context, ""));

  it("holds and offers times when the email he is answering asks him for them", async () => {
    emailAsksForMeetingTimes.mockResolvedValue(true);
    createEmailMeetingDraft.mockResolvedValue({ draft: "Reply and exact times", hold: { id: "new-hold" } });
    const res = await send();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hold: { id: "new-hold" } });
    expect(emailAsksForMeetingTimes).toHaveBeenCalledWith({ subject: "Partnership", text: "Could we schedule a strategy meeting next week?" });
    // No notes: the meeting is read from the email, never from the stock first-draft request.
    expect(createEmailMeetingDraft).toHaveBeenCalledWith(expect.objectContaining({
      instruction: "", recipient: { name: "Maya Rodriguez", email: "maya@example.com" }, timeZone: "America/New_York",
    }));
    expect(notesAskForMeetingTimes).not.toHaveBeenCalled();
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it("asks only about the newest message, never the quoted history", async () => {
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,"));
    await send({ body: '<div>Great call today. Thanks for the notes.</div><blockquote class="gmail_quote">Could you send me some times next week?</blockquote>' });
    expect(emailAsksForMeetingTimes).toHaveBeenCalledWith({ subject: "Partnership", text: "Great call today. Thanks for the notes." });
  });

  it("writes with brackets, and holds nothing, when the email doesn't ask him for times", async () => {
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,\n\n[your answer about the meeting]"));
    const res = await send();

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Hi Maya,\n\n[your answer about the meeting]");
    expect(noticeOf(res)).toBeNull();
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
    expect(getMeetingTypeProfiles).not.toHaveBeenCalled();
    expect(createCalendarHold).not.toHaveBeenCalled();
    expect(buildSystemPrompt.mock.calls[0][0]).toMatchObject({ instructionMode: "thread", schedulingMode: "manual" });
  });

  it("still writes the reply, and says why, when no times can be offered", async () => {
    emailAsksForMeetingTimes.mockResolvedValue(true);
    createEmailMeetingDraft.mockRejectedValue(new MeetingRequestError(
      "Only 2 available dates fit the requested window and travel time. Widen the dates or change the meeting length. No holds were created."));
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,\n\nI'm available [your available times]."));
    const res = await send();

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Hi Maya,\n\nI'm available [your available times].");
    expect(noticeOf(res)).toContain("Only 2 available dates fit the requested window");
    expect(noticeOf(res)).toContain("Fill in any bracketed details");
    expect(buildSystemPrompt.mock.calls[0][0]).toMatchObject({ instructionMode: "thread", schedulingMode: "manual" });
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  // Nothing stays held after a failure (a failed hold deletes its events), and the reply written instead names no
  // times, so any failure still leaves him a reply. Notes that asked for times get the error instead, as before.
  it.each([
    ["availability changes while writing", new HoldAvailabilityChanged("Calendar availability changed. Find new times before creating holds."),
      "Draft ready, without meeting times. Calendar availability changed."],
    ["the calendar can't be read", new Error("invalid_grant"), "Draft ready, without meeting times: they couldn't be added (invalid_grant)."],
    ["the holds can't be written", new Error("Calendar write failed"), "Draft ready, without meeting times: they couldn't be added (Calendar write failed)."],
  ])("still writes the reply, without times, when %s", async (_, error, notice) => {
    emailAsksForMeetingTimes.mockResolvedValue(true);
    createEmailMeetingDraft.mockRejectedValue(error);
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,\n\nI'm available [your available times]."));
    const res = await send();

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Hi Maya,\n\nI'm available [your available times].");
    expect(noticeOf(res)).toContain(notice);
  });

  it("returns the error for notes that asked for times, as before", async () => {
    notesAskForMeetingTimes.mockResolvedValue(true);
    createEmailMeetingDraft.mockRejectedValue(new Error("Calendar write failed"));
    const res = await POST(request({}, { instructionMode: "notes", schedulingMode: "offer" }, "Propose a few dates for lunch"));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Calendar write failed" });
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it("writes nothing more once he presses Stop while times are being found", async () => {
    emailAsksForMeetingTimes.mockResolvedValue(true);
    const stop = new AbortController();
    createEmailMeetingDraft.mockImplementation(async () => {
      stop.abort();
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    const payload = await request({}, firstDraft, "").json();
    const res = await POST(new Request("https://motion.test/api/draft", {
      method: "POST", body: JSON.stringify(payload), signal: stop.signal,
    }));

    expect(res.status).toBe(499);
    expect(streamAssistantText).not.toHaveBeenCalled();
  });

  it.each([
    ["when the reply already has holds", {}, { ...firstDraft, holdsInPlace: true }],
    ["when he is following up his own message", { from: "Arturo Natella <arturo@goamaru.com>", to: "Ana Lopez <ana@example.org>" },
      { ...firstDraft, recipientHeader: "Ana Lopez <ana@example.org>" }],
    ["about an email with no word of meeting", { body: "Thanks for the update." }, firstDraft],
    // A reply's subject repeats the thread's first message: an old ask there can't decide it.
    ["about an ask only in the subject", { subject: "Re: Could you send some times next week?", body: "Thanks for the update." }, firstDraft],
    // The ask inside a forward is someone else's, and the holds would carry the forwarder's name.
    ["about a forward", { subject: "Fwd: Partnership", body: "Could you send me some times next week?" }, firstDraft],
    ["about a forward its subject doesn't name", {
      body: "See below.\n\n---------- Forwarded message ---------\nFrom: Ana Lopez <ana@example.org>\n\nCould you send me some times next week?",
    }, firstDraft],
    ["for a client that doesn't offer times", {}, { instructionMode: "thread" }],
  ])("doesn't ask the AI %s, and only writes", async (_, replyingTo, context) => {
    streamAssistantText.mockResolvedValue(textStream("Hi"));
    const res = await send(replyingTo, context);

    expect(res.status).toBe(200);
    expect(emailAsksForMeetingTimes).not.toHaveBeenCalled();
    expect(createEmailMeetingDraft).not.toHaveBeenCalled();
    expect(buildSystemPrompt.mock.calls[0][0]).toMatchObject({ schedulingMode: "manual" });
  });
});

// Arturo, Oct 28 2026: a 1-hour lunch offer carried his 30-minute calendar link.
describe("POST /api/draft calendar links", () => {
  const inPerson = {
    ...profile, id: "in-person", name: "In person", meetingMode: "in_person" as const,
    bookingLink: "https://cal.example.com/lunch-hour", keywords: ["lunch"],
  };
  const notes = "Tell Maya I'd love an hour-long lunch next week. Send my calendar link so she can pick a time.";
  beforeEach(() => {
    gatherDraftFacts.mockResolvedValue({
      today: "Sunday, September 13, 2026", timeZone: "America/New_York",
      bookingLink: "https://cal.example.com/default", availability: [], schedulingRequested: false,
    });
    getMeetingTypeProfiles.mockResolvedValue([profile, inPerson]);
    streamAssistantText.mockResolvedValue(textStream("Hi Maya,"));
  });

  it("offers the link of the meeting a writing preview describes when the notes ask for it", async () => {
    const response = await POST(request({}, { instructionMode: "notes", schedulingMode: "manual" }, notes));
    expect(response.status).toBe(200);
    expect(buildSystemPrompt.mock.calls[0][1]).toMatchObject({ bookingLink: "https://cal.example.com/lunch-hour" });
  });

  it("keeps the default link, and still writes, when meeting types can't be read", async () => {
    getMeetingTypeProfiles.mockRejectedValue(new Error("Settings unavailable"));
    const response = await POST(request({}, { instructionMode: "notes", schedulingMode: "manual" }, notes));
    expect(response.status).toBe(200);
    expect(buildSystemPrompt.mock.calls[0][1]).toMatchObject({ bookingLink: "https://cal.example.com/default" });
  });

  it("offers the described meeting's link when the reply card writes without holds", async () => {
    decideAutomaticEmailHold.mockResolvedValue({ createHold: false, meetingType: null, reason: "He sends a link" });
    const response = await POST(request({}, {}, notes));
    expect(response.status).toBe(200);
    expect(createCalendarHold).not.toHaveBeenCalled();
    expect(buildSystemPrompt.mock.calls[0][1]).toMatchObject({ bookingLink: "https://cal.example.com/lunch-hour" });
  });
});

/* A replay redrafts an email as of its date (the comparison page). HubSpot's
   history runs to today, so a thread logged there would show today's writer
   the reply he actually sent: in a replay it shows only what had happened. */
describe("POST /api/draft's contact history in a replay", () => {
  const ASKED_AT = "2026-09-13T12:00:00.000Z";
  const activity = (subject: string, timestamp: string) => ({ type: "email", subject, body: `${subject}, in full.`, timestamp });
  const HIS_REPLY = activity("Re: Partnership", "2026-09-14T09:00:00.000Z");
  const HER_ASK = activity("Partnership", ASKED_AT);
  const PILOT = activity("Pilot scope", "2026-09-01T14:00:00.000Z");
  const UNDATED = activity("Undated note", "");
  const UNREADABLE = activity("Unreadable date", "sometime in September");

  beforeEach(() => {
    getContactProfile.mockResolvedValue({
      found: true,
      contact: {
        firstName: "Maya",
        lastName: "Rodriguez",
        jobTitle: "Partnerships Director",
        company: "Northstar",
        lifecycleStage: "opportunity",
        lastContactedAt: HIS_REPLY.timestamp,
      },
      company: { id: "company-1", name: "Northstar", domain: "northstar.org" },
      deals: [{ name: "Employer partnership", stage: "evaluation" }],
      recentActivity: [HIS_REPLY, HER_ASK, PILOT, UNDATED, UNREADABLE],
    });
  });
  const shown = () => buildSystemPrompt.mock.calls[0][1].contactHistory;
  const who = {
    name: "Maya Rodriguez",
    jobTitle: "Partnerships Director",
    company: "Northstar",
    lifecycleStage: "opportunity",
    deals: [{ name: "Employer partnership", stage: "evaluation" }],
  };

  it("keeps activity up to the replay's date, and drops later, undated and unreadable activity", async () => {
    const response = await runReplay({ asOf: new Date(ASKED_AT) }, () => POST(request()));
    expect(response.status).toBe(200);
    expect(shown()).toEqual({ ...who, lastContactedAt: null, recentActivity: [HER_ASK, PILOT] });
  });

  it("keeps the last-contacted date when it came by then", async () => {
    const response = await runReplay({ asOf: new Date("2026-09-20T12:00:00.000Z") }, () => POST(request()));
    expect(response.status).toBe(200);
    expect(shown()).toEqual({ ...who, lastContactedAt: HIS_REPLY.timestamp, recentActivity: [HIS_REPLY, HER_ASK, PILOT] });
  });

  it("keeps all of it outside a replay", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(shown()).toEqual({
      ...who,
      lastContactedAt: HIS_REPLY.timestamp,
      recentActivity: [HIS_REPLY, HER_ASK, PILOT, UNDATED, UNREADABLE],
    });
  });
});
