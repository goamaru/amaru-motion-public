import { beforeEach, describe, expect, it, vi } from "vitest";
const { completeAssistantText } = vi.hoisted(() => ({ completeAssistantText: vi.fn() }));
vi.mock("@/lib/assistant-provider", () => ({ completeAssistantText }));
import { writeMeetingReplyOpening } from "@/lib/meeting-reply";
import type { DraftContext } from "@/lib/draft-prompt";
beforeEach(() => completeAssistantText.mockReset());
describe("contextual scheduling reply", () => {
  it("supplies the conversation, user's notes and warm executive voice without asking AI to pick times", async () => {
    completeAssistantText.mockResolvedValue("Hi Maya,\n\nThe revised scope gives us a clear starting point. Let's work through the priorities together.");
    const context = { mode: "reply", replyingTo: { id: "m1", from: "Maya <maya@example.test>", body: "Can we review the revised scope?", subject: "Scope", date: "Oct 1" }, thread: [] } as unknown as DraftContext;
    await writeMeetingReplyOpening({ context, notes: "Focus on the budget", meetingTypeName: "Sales meeting", prospectName: "Maya" });
    const [messages] = completeAssistantText.mock.calls[0];
    expect(messages[0].content).toContain("Can we review the revised scope?");
    expect(messages[0].content).toContain("warm, decisive executive");
    expect(messages[0].content).toContain("Motion appends the exact three available times");
    expect(messages[0].content).toContain("Do not list or suggest dates");
    expect(messages[1].content).toContain("Focus on the budget");
  });
  it("greets the people the reply goes to when it answers his own follow-up", async () => {
    completeAssistantText.mockResolvedValue("Hi Ana,\n\nLet's find time to talk through the proposal.");
    const context = { mode: "reply", recipientHeader: "Ana Lopez <ana@example.test>", replyingTo: { id: "m1", from: "Arturo Natella <arturo@goamaru.com>", to: "Ana Lopez <ana@example.test>", body: "Following up on the proposal.", subject: "Proposal", date: "Oct 1" }, thread: [] } as unknown as DraftContext;
    await writeMeetingReplyOpening({ context, notes: "", meetingTypeName: "Sales meeting", prospectName: "Ana Lopez" });
    const [messages] = completeAssistantText.mock.calls[0];
    expect(messages[0].content).toMatch(/Recipient's first name: Ana\b/);
    expect(messages[0].content).not.toMatch(/Recipient's first name: Arturo/);
  });
  // Nov 19 2026: from an empty box the held times answer the email's ask for times. Anything else it asks still gets
  // its answer or a bracket, as the first draft from the conversation gives it: a price question can't vanish.
  it("answers the rest of the email under the first-draft rules when he wrote no notes", async () => {
    completeAssistantText.mockResolvedValue("Hi Maya,\n\nThe per-seat price is [your per-seat price].");
    const context = { mode: "reply", instructionMode: "thread", replyingTo: { id: "m1", from: "Maya <maya@example.test>",
      body: "What's the per-seat price? Also, could you suggest some times after Thanksgiving?", subject: "Pilot", date: "Nov 16" }, thread: [] } as unknown as DraftContext;
    await writeMeetingReplyOpening({ context, notes: "", meetingTypeName: "Strategy session", prospectName: "Maya" });
    const system = completeAssistantText.mock.calls[0][0][0].content;
    expect(system).toContain("## First draft from the conversation");
    expect(system).toContain("Answer everything else the email asks");
    expect(system).toContain("Motion appends the exact three available times");
    expect(system).toContain("never write a placeholder for them");
    expect(system).not.toContain("Write only the greeting and one or two short paragraphs");
  });
  it("rejects an empty model result so it cannot silently erase existing writing", async () => {
    completeAssistantText.mockResolvedValue("  ");
    await expect(writeMeetingReplyOpening({ notes: "", meetingTypeName: "Coaching", prospectName: "Maya" })).rejects.toThrow("AI did not return a reply");
  });
});
