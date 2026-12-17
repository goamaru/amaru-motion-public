import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposedTime } from "@/lib/types";

const { patchEvent, confirmEvent, createZoomMeeting, isZoomConfigured, getSetting } =
  vi.hoisted(() => ({
    patchEvent: vi.fn(),
    confirmEvent: vi.fn(),
    createZoomMeeting: vi.fn(),
    isZoomConfigured: vi.fn(),
    getSetting: vi.fn(),
  }));

vi.mock("@/lib/google-calendar", () => ({ patchEvent, confirmEvent, createEvent: vi.fn(), deleteEvent: vi.fn() }));
vi.mock("@/lib/zoom", () => ({ createZoomMeeting, isZoomConfigured }));
vi.mock("@/lib/settings", () => ({ getSetting }));
vi.mock("@/lib/db", () => ({ query: vi.fn() }));

import {
  buildConfirmedMeetingPatch,
  confirmHoldSlotAsMeeting,
  HoldConfirmError,
} from "@/lib/hold-confirm";

const ZOOM_SLOT: ProposedTime = {
  start: "2026-09-10T14:00:00.000Z",
  end: "2026-09-10T14:30:00.000Z",
  google_event_id: "hold-ev",
  calendar_event_ids: ["hold-ev"],
  meeting_mode: "zoom",
};

const IN_PERSON_SLOT: ProposedTime = {
  start: "2026-09-10T14:00:00.000Z",
  end: "2026-09-10T14:30:00.000Z",
  google_event_id: "meet-ev",
  calendar_event_ids: ["travel-to", "meet-ev", "travel-from"],
  meeting_mode: "in_person",
  protected_start: "2026-09-10T13:00:00.000Z",
  protected_end: "2026-09-10T16:00:00.000Z",
};

const HOLD = { prospect_name: "Kristina Dunmore", prospect_email: "kristina.dunmore@gmail.com" };

beforeEach(() => {
  patchEvent.mockReset().mockResolvedValue({ hangoutLink: "https://meet.google.com/abc-defg-hij" });
  confirmEvent.mockReset().mockResolvedValue({});
  createZoomMeeting.mockReset();
  isZoomConfigured.mockReset().mockResolvedValue(false);
  getSetting.mockReset().mockImplementation(async (key: string, fallback = "") =>
    key === "email_from_name" ? "Arturo Natella" : key === "scheduling_time_zone" ? "America/New_York" : fallback
  );
});

describe("buildConfirmedMeetingPatch", () => {
  it("invites the prospect with a clean title and never leaks the hold's notes", () => {
    const patch = buildConfirmedMeetingPatch({
      prospectName: "Kristina Dunmore",
      prospectEmail: "kristina.dunmore@gmail.com",
      senderName: "Arturo Natella",
      slot: ZOOM_SLOT,
      provider: "google-meet",
      conferenceRequestId: "req-1",
    });

    expect(patch.status).toBe("confirmed");
    expect(patch.summary).toBe("Kristina Dunmore / Arturo Natella");
    expect(patch.attendees).toEqual([{ email: "kristina.dunmore@gmail.com" }]);
    expect(patch.description).not.toMatch(/hold|Outreach|prospect/i);
    expect(patch.conferenceData?.createRequest?.conferenceSolutionKey?.type).toBe("hangoutsMeet");
    expect(patch.conferenceData?.createRequest?.requestId).toBe("req-1");
    expect(patch.extendedProperties?.private?.amaru_meeting_provider).toBe("google-meet");
  });

  it("puts the Zoom link where every calendar shows it", () => {
    const patch = buildConfirmedMeetingPatch({
      prospectName: "Kristina Dunmore",
      prospectEmail: "kristina.dunmore@gmail.com",
      senderName: "Arturo Natella",
      slot: ZOOM_SLOT,
      provider: "zoom",
      zoom: { meetingId: "9001", joinUrl: "https://zoom.us/j/9001", startUrl: "https://zoom.us/s/9001" },
    });

    expect(patch.location).toBe("https://zoom.us/j/9001");
    expect(patch.description).toContain("Join Zoom: https://zoom.us/j/9001");
    expect(patch.conferenceData).toBeUndefined();
    expect(patch.extendedProperties?.private?.amaru_zoom_join_url).toBe("https://zoom.us/j/9001");
  });

  it("confirms without an invite when the hold has no email", () => {
    const patch = buildConfirmedMeetingPatch({
      prospectName: "Kristina Dunmore",
      prospectEmail: null,
      senderName: "Arturo Natella",
      slot: IN_PERSON_SLOT,
      provider: "none",
    });
    expect(patch.attendees).toBeUndefined();
    expect(patch.conferenceData).toBeUndefined();
    expect(patch.location).toBeUndefined();
  });
});

describe("confirmHoldSlotAsMeeting", () => {
  it("emails the invite and asks Google for a Meet link when Zoom is not set up", async () => {
    const result = await confirmHoldSlotAsMeeting(HOLD, ZOOM_SLOT);

    expect(patchEvent).toHaveBeenCalledTimes(1);
    const [eventId, patch, options] = patchEvent.mock.calls[0] as [string, { summary: string }, Record<string, unknown>];
    expect(eventId).toBe("hold-ev");
    expect(patch.summary).toBe("Kristina Dunmore / Arturo Natella");
    expect(options).toEqual({ sendUpdates: "all", conferenceDataVersion: 1 });
    expect(result).toEqual({
      provider: "google-meet",
      meetingEventId: "hold-ev",
      meetingLink: "https://meet.google.com/abc-defg-hij",
      invited: true,
    });
    expect(confirmEvent).not.toHaveBeenCalled();
  });

  it("creates a Zoom meeting when Zoom is configured", async () => {
    isZoomConfigured.mockResolvedValue(true);
    createZoomMeeting.mockResolvedValue({
      meetingId: "9001",
      joinUrl: "https://zoom.us/j/9001",
      startUrl: "https://zoom.us/s/9001",
    });

    const result = await confirmHoldSlotAsMeeting(HOLD, ZOOM_SLOT);

    expect(createZoomMeeting).toHaveBeenCalledWith({
      topic: "Kristina Dunmore / Arturo Natella",
      start: ZOOM_SLOT.start,
      end: ZOOM_SLOT.end,
      timeZone: "America/New_York",
    });
    const [, , options] = patchEvent.mock.calls[0] as [string, unknown, Record<string, unknown>];
    expect(options).toEqual({ sendUpdates: "all" });
    expect(result.provider).toBe("zoom");
    expect(result.meetingLink).toBe("https://zoom.us/j/9001");
  });

  it("falls back to Google Meet when Zoom fails, so the invite still goes out", async () => {
    isZoomConfigured.mockResolvedValue(true);
    createZoomMeeting.mockRejectedValue(new Error("Zoom API request failed."));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await confirmHoldSlotAsMeeting(HOLD, ZOOM_SLOT);

    expect(result.provider).toBe("google-meet");
    expect(result.meetingLink).toBe("https://meet.google.com/abc-defg-hij");
  });

  it("promotes in-person travel blocks without inviting the prospect to them", async () => {
    const result = await confirmHoldSlotAsMeeting(HOLD, IN_PERSON_SLOT);

    const [eventId, patch, options] = patchEvent.mock.calls[0] as [string, { conferenceData?: unknown }, Record<string, unknown>];
    expect(eventId).toBe("meet-ev");
    expect(patch.conferenceData).toBeUndefined();
    expect(options).toEqual({ sendUpdates: "all" });
    expect(confirmEvent.mock.calls.map(([id]) => id).sort()).toEqual(["travel-from", "travel-to"]);
    expect(result.provider).toBe("none");
  });

  it("does not send updates when there is nobody to invite", async () => {
    await confirmHoldSlotAsMeeting({ prospect_name: "Jim", prospect_email: null }, ZOOM_SLOT);
    const [, , options] = patchEvent.mock.calls[0] as [string, unknown, Record<string, unknown>];
    expect(options.sendUpdates).toBe("none");
  });

  it("refuses a slot with no tracked event", async () => {
    await expect(
      confirmHoldSlotAsMeeting(HOLD, { start: ZOOM_SLOT.start, end: ZOOM_SLOT.end })
    ).rejects.toBeInstanceOf(HoldConfirmError);
    expect(patchEvent).not.toHaveBeenCalled();
  });

  it("surfaces a Google failure as a retryable confirm error", async () => {
    patchEvent.mockRejectedValue(new Error("Backend Error"));
    await expect(confirmHoldSlotAsMeeting(HOLD, ZOOM_SLOT)).rejects.toThrow(
      /Could not confirm 1 calendar event/
    );
  });
});
