import { describe, it, expect, vi, beforeEach } from "vitest";

const getEvent = vi.fn();
const updateEvent = vi.fn();
const deleteEvent = vi.fn();
const updateZoomMeeting = vi.fn();
const deleteZoomMeeting = vi.fn();

vi.mock("@/lib/google-calendar", () => ({
  getEvent: (...a: unknown[]) => getEvent(...a),
  updateEvent: (...a: unknown[]) => updateEvent(...a),
  deleteEvent: (...a: unknown[]) => deleteEvent(...a),
}));
vi.mock("@/lib/calendar-events", () => ({
  getZoomMeetingId: (e: { extendedProperties?: { private?: Record<string, string> } }) =>
    e?.extendedProperties?.private?.amaru_zoom_meeting_id ?? null,
}));
vi.mock("@/lib/zoom", () => ({
  updateZoomMeeting: (...a: unknown[]) => updateZoomMeeting(...a),
  deleteZoomMeeting: (...a: unknown[]) => deleteZoomMeeting(...a),
}));

const { rescheduleCalendarEvent, removeCalendarEvent, AllDayEditError } = await import(
  "@/lib/calendar-edit"
);

const timedEvent = (over: Record<string, unknown> = {}) => ({
  id: "evt1",
  summary: "Client call",
  start: { dateTime: "2026-07-24T10:00:00-04:00", timeZone: "America/New_York" },
  end: { dateTime: "2026-07-24T11:00:00-04:00", timeZone: "America/New_York" },
  ...over,
});

const zoomBacked = () =>
  timedEvent({
    extendedProperties: { private: { amaru_zoom_meeting_id: "zoom-123" } },
  });

beforeEach(() => {
  getEvent.mockReset().mockResolvedValue(timedEvent());
  updateEvent.mockReset().mockResolvedValue({ id: "evt1", htmlLink: "https://cal/evt1" });
  deleteEvent.mockReset().mockResolvedValue(undefined);
  updateZoomMeeting.mockReset().mockResolvedValue(undefined);
  deleteZoomMeeting.mockReset().mockResolvedValue(undefined);
});

describe("rescheduleCalendarEvent — Zoom stays in sync", () => {
  it("moves a plain event without touching Zoom", async () => {
    await rescheduleCalendarEvent("evt1", {
      start: "2026-07-25T10:00:00",
      end: "2026-07-25T11:00:00",
      timeZone: "America/New_York",
    });
    expect(updateEvent).toHaveBeenCalledTimes(1);
    expect(updateZoomMeeting).not.toHaveBeenCalled();
  });

  it("moves the Zoom meeting too, so the link is not left at the old time", async () => {
    getEvent.mockResolvedValue(zoomBacked());
    await rescheduleCalendarEvent("evt1", {
      start: "2026-07-25T10:00:00",
      end: "2026-07-25T11:00:00",
      timeZone: "America/New_York",
    });
    expect(updateZoomMeeting).toHaveBeenCalledTimes(1);
    const [id, payload] = updateZoomMeeting.mock.calls[0];
    expect(id).toBe("zoom-123");
    expect(payload.start).toBe("2026-07-25T10:00:00");
    expect(payload.end).toBe("2026-07-25T11:00:00");
  });

  it("does not move the calendar event if the Zoom update fails", async () => {
    // Better to fail loudly than to leave the meeting and its link disagreeing.
    getEvent.mockResolvedValue(zoomBacked());
    updateZoomMeeting.mockRejectedValue(new Error("zoom 429"));
    await expect(
      rescheduleCalendarEvent("evt1", {
        start: "2026-07-25T10:00:00",
        end: "2026-07-25T11:00:00",
        timeZone: "America/New_York",
      })
    ).rejects.toThrow(/zoom/i);
    expect(updateEvent).not.toHaveBeenCalled();
  });

  it("refuses to reschedule an all-day event", async () => {
    getEvent.mockResolvedValue({
      id: "evt1",
      summary: "Offsite",
      start: { date: "2026-07-24" },
      end: { date: "2026-07-25" },
    });
    await expect(
      rescheduleCalendarEvent("evt1", {
        start: "2026-07-25T10:00:00",
        end: "2026-07-25T11:00:00",
        timeZone: "America/New_York",
      })
    ).rejects.toThrow(AllDayEditError);
    expect(updateEvent).not.toHaveBeenCalled();
  });
});

describe("removeCalendarEvent — no orphaned Zoom meetings", () => {
  it("deletes a plain event", async () => {
    await removeCalendarEvent("evt1");
    expect(deleteEvent).toHaveBeenCalledWith("evt1");
    expect(deleteZoomMeeting).not.toHaveBeenCalled();
  });

  it("deletes the Zoom meeting before the calendar event", async () => {
    getEvent.mockResolvedValue(zoomBacked());
    await removeCalendarEvent("evt1");
    expect(deleteZoomMeeting).toHaveBeenCalledWith("zoom-123");
    expect(deleteEvent).toHaveBeenCalledWith("evt1");
  });

  it("does not delete the calendar event if the Zoom delete fails", async () => {
    getEvent.mockResolvedValue(zoomBacked());
    deleteZoomMeeting.mockRejectedValue(new Error("zoom 500"));
    await expect(removeCalendarEvent("evt1")).rejects.toThrow(/zoom/i);
    expect(deleteEvent).not.toHaveBeenCalled();
  });

  it("reports back what it deleted", async () => {
    const r = await removeCalendarEvent("evt1");
    expect(r.summary).toBe("Client call");
    expect(r.hadZoom).toBe(false);
  });
});
