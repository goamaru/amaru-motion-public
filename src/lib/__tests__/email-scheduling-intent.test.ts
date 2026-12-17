import { beforeEach, describe, expect, it, vi } from "vitest";

const completeAssistantText = vi.hoisted(() => vi.fn<(messages: Array<{ role: string; content: string }>, options?: unknown) => Promise<string>>());
vi.mock("@/lib/assistant-provider", () => ({ completeAssistantText }));

import { emailAsksForMeetingTimes, notesAskForMeetingTimes } from "../email-scheduling-intent";

beforeEach(() => {
  completeAssistantText.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("whether the notes ask for meeting times", () => {
  it("shows the AI the notes alone, steadily, and asks for one answer", async () => {
    completeAssistantText.mockResolvedValue('{"offerTimes": true}');
    await notesAskForMeetingTimes("I need it to book me some in-person lunches");

    const [messages, options] = completeAssistantText.mock.calls[0];
    expect(options).toEqual({ temperature: 0 });
    expect(messages.map((message) => message.role)).toEqual(["system", "user"]);
    // Nothing but the notes: the email being answered can't decide for him.
    expect(JSON.parse(messages[1].content)).toEqual({ notes: "I need it to book me some in-person lunches" });
    const system = messages[0].content;
    expect(system).toContain('"it", the AI or Motion');
    expect(system).toContain("accept or confirm a time already chosen");
    expect(system).toContain("ask the other person to pick, propose or send their own times");
    expect(system).toContain("will send times later");
    expect(system).toContain("When unsure, answer false.");
  });

  it.each([
    ['{"offerTimes": true}', true],
    ['```json\n{"offerTimes": true}\n```', true],
    ['{"offerTimes": false}', false],
    ['{"offerTimes": "true"}', false],
    ["yes", false],
    ["", false],
  ])("reads %j as %s", async (answer, expected) => {
    completeAssistantText.mockResolvedValue(answer);
    expect(await notesAskForMeetingTimes("Propose a few dates")).toBe(expected);
  });

  it("answers no when the AI can't be reached", async () => {
    completeAssistantText.mockRejectedValue(new Error("Assistant unavailable"));
    expect(await notesAskForMeetingTimes("Propose a few dates")).toBe(false);
  });
});

/* Arturo, Nov 19 2026: Write with AI on an empty reply to "Could you suggest
   some times after Thanksgiving…?" wrote "[your available times]". An empty
   box answers the email he chose, so the AI reads that email and decides. */
describe("whether the email being answered asks Arturo for times", () => {
  const email = { subject: "Re: Connection", text: "Could you suggest some times after Thanksgiving for us all to have an hour Zoom?" };

  it("shows the AI the email's subject and newest words alone, steadily, and asks for one answer", async () => {
    completeAssistantText.mockResolvedValue('{"offerTimes": true}');
    expect(await emailAsksForMeetingTimes(email)).toBe(true);

    const [messages, options] = completeAssistantText.mock.calls[0];
    expect(options).toEqual({ temperature: 0 });
    expect(messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(JSON.parse(messages[1].content)).toEqual(email);
    const system = messages[0].content;
    // A time they propose is his to accept or decline, never a cue to offer others, even with "if not, send times".
    expect(system).toContain("proposes its own time");
    expect(system).toContain('even when it adds "if not, send me some times"');
    expect(system).toContain("booking or calendar link");
    // An introducer leaving two people to find a time isn't asking him for his.
    expect(system).toContain("introduces Arturo");
    expect(system).toContain("forwards or quotes");
    // On a reply the subject repeats the thread's first message.
    expect(system).toContain("The subject is context only");
    expect(system).toContain("When unsure, answer false.");
  });

  it("keeps a long email to its first 4,000 characters", async () => {
    completeAssistantText.mockResolvedValue('{"offerTimes": false}');
    await emailAsksForMeetingTimes({ subject: "Notes", text: "a".repeat(5_000) });
    expect(JSON.parse(completeAssistantText.mock.calls[0][0][1].content).text).toHaveLength(4_000);
  });

  it.each([
    ['{"offerTimes": true}', true],
    ['{"offerTimes": false}', false],
    ['{"offerTimes": "true"}', false],
    ["yes", false],
  ])("reads %j as %s", async (answer, expected) => {
    completeAssistantText.mockResolvedValue(answer);
    expect(await emailAsksForMeetingTimes(email)).toBe(expected);
  });

  it("answers no when the AI can't be reached", async () => {
    completeAssistantText.mockRejectedValue(new Error("Assistant unavailable"));
    expect(await emailAsksForMeetingTimes(email)).toBe(false);
  });
});
