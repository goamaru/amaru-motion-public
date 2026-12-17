import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const { requireAuth, suggestCalendarHolds, writeMeetingReplyOpening } = vi.hoisted(() => ({ requireAuth: vi.fn(), suggestCalendarHolds: vi.fn(), writeMeetingReplyOpening: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/hold-suggestions", () => ({ suggestCalendarHolds, DEFAULT_BUSINESS_DAY_WINDOW: 5, DEFAULT_MIN_LEAD_BUSINESS_DAYS: 3 }));
vi.mock("@/lib/meeting-reply", () => ({ writeMeetingReplyOpening }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn(async () => "Arturo") }));
vi.mock("@/lib/calendar-busy", () => ({ getSchedulingTimeZone: vi.fn(async () => "America/New_York") }));
import { POST } from "@/app/api/holds/prepare/route";
const slots = [6,7,8].map((day) => ({ start: `2026-10-0${day}T14:00:00Z`, end: `2026-10-0${day}T14:30:00Z` }));
const input = { prospect_name: "Maya", duration_minutes: 30, booking_link: "https://example.test/sales", meeting_mode: "zoom", write_reply: true, meeting_type_name: "Sales meeting", draft_notes: "Discuss the revised scope", draft_context: { mode: "reply" } };
const request = (body: Record<string, unknown> = input, signal?: AbortSignal) => new NextRequest("http://localhost/api/holds/prepare", { method: "POST", body: JSON.stringify(body), signal });
beforeEach(() => { vi.clearAllMocks(); requireAuth.mockResolvedValue(null); suggestCalendarHolds.mockResolvedValue(slots); writeMeetingReplyOpening.mockResolvedValue("Hi Maya,\n\nLet's review the revised scope together."); });
describe("meeting reply preparation", () => {
  it("combines contextual writing with exact calendar slots and the selected booking link", async () => {
    const response = await POST(request());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.slots).toEqual(slots);
    expect(body.emailOffer).toContain("Tuesday, October 6 from 10:00 AM to 10:30 AM EDT");
    expect(body.emailOffer).toContain("https://example.test/sales");
    expect(body.emailDraft).toBe(`${body.emailIntro}\n\n${body.emailOffer}`);
    expect(body.hold).toBeUndefined();
    expect(writeMeetingReplyOpening).toHaveBeenCalledWith({ context: input.draft_context, conversationExcerpt: undefined, notes: input.draft_notes, meetingTypeName: "Sales meeting", prospectName: "Maya" });
  });
  it("does not generate a reply when three real options are unavailable", async () => {
    suggestCalendarHolds.mockResolvedValue(slots.slice(0, 2));
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(writeMeetingReplyOpening).not.toHaveBeenCalled();
  });
  it("returns a recoverable failure when writing fails", async () => {
    writeMeetingReplyOpening.mockRejectedValue(new Error("Writing unavailable"));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Writing unavailable" });
  });
  it("uses pasted conversations outside email and includes a sign-off for copying", async () => {
    const req = new NextRequest("http://localhost/api/holds/prepare", { method: "POST", body: JSON.stringify({ ...input, conversation_excerpt: "LinkedIn: Could we talk about coaching?", include_signoff: true, draft_context: { mode: "new" } }) });
    const body = await (await POST(req)).json();
    expect(writeMeetingReplyOpening).toHaveBeenCalledWith(expect.objectContaining({ conversationExcerpt: "LinkedIn: Could we talk about coaching?", context: { mode: "new" } }));
    expect(body.emailDraft).toMatch(/Best,\nArturo$/);
  });
  it("keeps the non-AI offer available", async () => {
    const response = await POST(request({ ...input, write_reply: false }));
    expect(response.status).toBe(200);
    expect((await response.json()).emailIntro).toBeUndefined();
    expect(writeMeetingReplyOpening).not.toHaveBeenCalled();
  });
  it("stops an aborted preview before invoking AI", async () => {
    const controller = new AbortController(); controller.abort();
    expect((await POST(request(input, controller.signal))).status).toBe(499);
    expect(writeMeetingReplyOpening).not.toHaveBeenCalled();
  });
  it("offers only lunch times for a lunch, and says which times were full", async () => {
    const response = await POST(request({ ...input, meal: "lunch" }));
    expect(response.status).toBe(200);
    expect(suggestCalendarHolds).toHaveBeenCalledWith(expect.objectContaining({ startTimes: ["12:00", "12:30", "13:00"] }));
    expect(writeMeetingReplyOpening).toHaveBeenCalledWith(expect.objectContaining({ meetingTypeName: "lunch (Sales meeting)" }));

    suggestCalendarHolds.mockResolvedValue(slots.slice(0, 2));
    const short = await POST(request({ ...input, meal: "lunch" }));
    expect(short.status).toBe(409);
    expect(await short.json()).toEqual({
      error: "Only 2 open dates were found for lunch at 12:00, 12:30, or 1:00 PM between 3 and 7 business days from today. No holds were created.",
    });
  });
  it("searches any time when no meal is chosen, and refuses a meal it doesn't know", async () => {
    await POST(request({ ...input, meal: null }));
    expect(suggestCalendarHolds.mock.calls[0][0].startTimes).toBeUndefined();
    const response = await POST(request({ ...input, meal: "brunch" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Choose breakfast, lunch, or dinner" });
    expect(suggestCalendarHolds).toHaveBeenCalledTimes(1);
  });
  it("requires authentication before calendar or AI work", async () => {
    requireAuth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await POST(request())).status).toBe(401);
    expect(suggestCalendarHolds).not.toHaveBeenCalled();
    expect(writeMeetingReplyOpening).not.toHaveBeenCalled();
  });
});
