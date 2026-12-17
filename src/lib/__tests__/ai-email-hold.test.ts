import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FullMessage } from "@/lib/google-gmail";
import { defaultMeetingTypeProfiles } from "@/lib/meeting-types";

const { completeAssistantText } = vi.hoisted(() => ({
  completeAssistantText: vi.fn(),
}));

vi.mock("@/lib/assistant-provider", () => ({ completeAssistantText }));

import {
  decideAutomaticEmailHold,
  parseAutomaticHoldDecision,
  shouldConsiderAutomaticHold,
} from "@/lib/ai-email-hold";

const profiles = defaultMeetingTypeProfiles("https://cal.example.com/default");

function message(body: string): FullMessage {
  return {
    id: "message-1",
    threadId: "thread-1",
    from: "Maya Rodriguez <maya@example.com>",
    to: "arturo@goamaru.com",
    subject: "Partnership conversation",
    snippet: body,
    body,
    date: "2026-09-13T12:00:00.000Z",
    isRead: true,
    attachments: [],
  };
}

beforeEach(() => {
  completeAssistantText.mockReset();
});

describe("automatic email holds", () => {
  // Agreeing to meet is Arturo's decision. An email that asks to meet is
  // context, never permission — in a brief exactly as in notes.
  it("lets only Arturo's instruction ask for holds, in brief mode too", () => {
    const askingToMeet = message("Could we find 30 minutes to connect next week?");

    expect(
      shouldConsiderAutomaticHold("thank her for the deck", {
        mode: "reply",
        instructionMode: "brief",
        replyingTo: askingToMeet,
      })
    ).toBe(false);
    expect(
      shouldConsiderAutomaticHold("yes, propose some times next week", {
        mode: "reply",
        instructionMode: "brief",
        replyingTo: askingToMeet,
      })
    ).toBe(true);
  });

  it("ignores scheduling language that only appears in quoted history", () => {
    const body = `<div dir="ltr">Thanks, the signed contract is attached.</div><div class="gmail_quote"><div class="gmail_attr">On Mon, Sep 14, 2026 at 9:02 AM Arturo Natella &lt;arturo@goamaru.com&gt; wrote:<br></div><blockquote class="gmail_quote">Would a quick call this week help us finalize?</blockquote></div>`;

    expect(
      shouldConsiderAutomaticHold("Draft a warm executive reply", {
        mode: "reply",
        instructionMode: "brief",
        replyingTo: message(body),
      })
    ).toBe(false);
  });

  it("ignores courtesy phrases that merely contain scheduling words", () => {
    expect(
      shouldConsiderAutomaticHold("Draft a warm executive reply", {
        mode: "reply",
        instructionMode: "brief",
        replyingTo: message(
          "Feel free to reach out with questions. Thanks for your time."
        ),
      })
    ).toBe(false);
  });

  it("lets Arturo's own notes decide whether the reply schedules", () => {
    const askingToMeet = message("Could we find 30 minutes next week?");

    expect(
      shouldConsiderAutomaticHold("tell her the deck comes first", {
        mode: "reply",
        instructionMode: "notes",
        replyingTo: askingToMeet,
      })
    ).toBe(false);
    expect(
      shouldConsiderAutomaticHold("yes — propose some times next week", {
        mode: "reply",
        instructionMode: "notes",
        replyingTo: askingToMeet,
      })
    ).toBe(true);
  });

  it("never adds holds to a reply whose earlier holds are still in place", () => {
    expect(
      shouldConsiderAutomaticHold("yes — propose some times next week", {
        mode: "reply",
        instructionMode: "notes",
        holdsInPlace: true,
        replyingTo: message("Could we find 30 minutes next week?"),
      })
    ).toBe(false);
  });

  it("tells the classifier that Arturo's notes decide, not the email", async () => {
    completeAssistantText.mockResolvedValue(
      '{"createHold":false,"meetingTypeId":"","reason":"The notes do not ask"}'
    );

    await decideAutomaticEmailHold({
      instruction: "thanks for the call — deck attached",
      context: {
        mode: "reply",
        instructionMode: "notes",
        replyingTo: message("Could we schedule a strategy meeting next week?"),
      },
      profiles,
    });

    const [messages] = completeAssistantText.mock.calls[0];
    expect(messages[0].content).toMatch(/Arturo's notes decide/i);
  });

  it("lets only Arturo's notes justify holds when the classifier is unavailable", async () => {
    completeAssistantText.mockRejectedValue(new Error("provider unavailable"));

    const decision = await decideAutomaticEmailHold({
      instruction: "thanks for the call — deck attached",
      context: {
        mode: "reply",
        instructionMode: "notes",
        replyingTo: message("Could we schedule a 60 minute strategy meeting next week?"),
      },
      profiles,
    });

    expect(decision.createHold).toBe(false);
  });

  it("gives the classifier the sender's new message, not markup or quoted history", async () => {
    completeAssistantText.mockResolvedValue(
      '{"createHold":false,"meetingTypeId":"","reason":"Not needed"}'
    );
    const body = `<div dir="ltr">Could we schedule a strategy session next week?</div><div class="gmail_quote"><blockquote class="gmail_quote">QUOTED_MARKER from last month</blockquote></div>`;

    await decideAutomaticEmailHold({
      instruction: "propose a few times for it",
      context: { mode: "reply", instructionMode: "brief", replyingTo: message(body) },
      profiles,
    });

    const [messages] = completeAssistantText.mock.calls[0];
    const userContent = messages[1].content as string;
    expect(userContent).toContain("Could we schedule a strategy session next week?");
    expect(userContent).not.toContain("QUOTED_MARKER");
    expect(userContent).not.toContain("<div");
  });

  it("never creates new holds during polish or forward actions", () => {
    const schedulingMessage = message("Could we find 30 minutes next week?");
    expect(
      shouldConsiderAutomaticHold("Polish this", {
        mode: "reply",
        instructionMode: "polish",
        replyingTo: schedulingMessage,
      })
    ).toBe(false);
    expect(
      shouldConsiderAutomaticHold("Forward this", {
        mode: "forward",
        instructionMode: "brief",
        replyingTo: schedulingMessage,
      })
    ).toBe(false);
  });

  it("honors the model's meeting-type selection", () => {
    const decision = parseAutomaticHoldDecision(
      '{"createHold":true,"meetingTypeId":"strategy-meeting","reason":"Partnership decision"}',
      profiles,
      "partnership strategy"
    );

    expect(decision?.createHold).toBe(true);
    expect(decision?.meetingType?.name).toBe("Strategy meeting");
  });

  it("keeps the meal the model reads from the notes or the email", () => {
    const decision = parseAutomaticHoldDecision(
      '{"createHold":true,"meetingTypeId":"in-person","meal":"dinner","reason":"Dinner invitation"}',
      profiles,
      "dinner next week"
    );
    expect(decision?.meal).toBe("dinner");
    expect(
      parseAutomaticHoldDecision('{"createHold":true,"meetingTypeId":"in-person","meal":"brunch"}', profiles, "")?.meal
    ).toBeNull();
  });

  it("takes the meal from Arturo's notes when the model leaves it out", async () => {
    completeAssistantText.mockResolvedValue('{"createHold":true,"meetingTypeId":"in-person","reason":"Lunch"}');
    const decision = await decideAutomaticEmailHold({
      instruction: "offer some times for an in person lunch",
      context: { mode: "reply", instructionMode: "notes", replyingTo: message("Good to see you!") },
      profiles,
    });
    expect(decision.meal).toBe("lunch");
  });

  it("respects the model's 'not a meal' when the notes only mention one", async () => {
    completeAssistantText.mockResolvedValue('{"createHold":true,"meetingTypeId":"intro-call","meal":null,"reason":"Call"}');
    const decision = await decideAutomaticEmailHold({
      instruction: "Thanks for dinner last night! Can we find a time for a call next week?",
      context: { mode: "reply", instructionMode: "notes", replyingTo: message("Great to see you.") },
      profiles,
    });
    expect(decision.createHold).toBe(true);
    expect(decision.meal).toBeNull();
  });

  it("takes the meal from the notes when the model is unavailable", async () => {
    completeAssistantText.mockRejectedValue(new Error("provider unavailable"));
    const decision = await decideAutomaticEmailHold({
      instruction: "yes, propose some times for lunch next week",
      context: { mode: "reply", instructionMode: "brief", replyingTo: message("Good to see you!") },
      profiles,
    });
    expect(decision.createHold).toBe(true);
    expect(decision.meal).toBe("lunch");
  });

  it("does not create holds when the model recognizes an already-confirmed meeting", async () => {
    completeAssistantText.mockResolvedValue(
      '{"createHold":false,"meetingTypeId":"","reason":"Already confirmed"}'
    );

    const decision = await decideAutomaticEmailHold({
      instruction: "confirm the meeting",
      context: {
        mode: "reply",
        instructionMode: "brief",
        replyingTo: message(
          "Our meeting is confirmed for Tuesday at 2 PM. Looking forward to it."
        ),
      },
      profiles,
    });

    expect(completeAssistantText).toHaveBeenCalled();
    expect(decision.createHold).toBe(false);
  });

  it("falls back to an explicit request if the classifier is unavailable", async () => {
    completeAssistantText.mockRejectedValue(new Error("provider unavailable"));

    const decision = await decideAutomaticEmailHold({
      instruction: "yes, propose some times",
      context: {
        mode: "reply",
        instructionMode: "brief",
        replyingTo: message(
          "Could we schedule a 60 minute strategy meeting next week?"
        ),
      },
      profiles,
    });

    expect(decision.createHold).toBe(true);
    expect(decision.meetingType?.name).toBe("Strategy meeting");
  });
});

it("never considers automatic holds from a writing preview", () => {
  expect(shouldConsiderAutomaticHold("Offer three times to schedule a meeting next week", { mode: "reply", instructionMode: "notes", schedulingMode: "manual" })).toBe(false);
});
