import { beforeEach, describe, expect, it, vi } from "vitest";

/* Motion keeps in sync only the Zoom meetings it made, and makes one only
   when an event is switched to Zoom. An event whose Zoom link came from
   someone else (an invite, or one added from an email) reads as Zoom too,
   but moving or editing it must leave that meeting alone: making a new one
   would put a stray meeting on Arturo's Zoom, send it the event's text as
   its agenda, and point Join at it. */

const { getEvent, updateEvent, createZoomMeeting, updateZoomMeeting, deleteZoomMeeting } = vi.hoisted(() => ({
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  createZoomMeeting: vi.fn(),
  updateZoomMeeting: vi.fn(),
  deleteZoomMeeting: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/google-calendar", () => ({
  getEvent,
  updateEvent,
  deleteEvent: vi.fn(),
  respondToEventInvitation: vi.fn(),
}));
vi.mock("@/lib/zoom", () => ({
  ZoomConfigurationError: class ZoomConfigurationError extends Error {},
  createZoomMeeting,
  updateZoomMeeting,
  deleteZoomMeeting,
}));

import { PATCH } from "@/app/api/calendar/events/[id]/route";
import { MOTION_EVENT_PRIVATE_KEYS, mapGoogleCalendarEvent } from "@/lib/calendar-events";
import { emailEventRequest } from "@/lib/email-calendar-event";

const REGISTER = "https://us06web.zoom.us/meeting/register/7QSIOZEcQPatKuyURbFMrA";
const times = {
  start: { dateTime: "2026-11-04T07:30:00-05:00", timeZone: "America/New_York" },
  end: { dateTime: "2026-11-04T08:30:00-05:00", timeZone: "America/New_York" },
};

/** A client's Zoom invite: their link in Location, nothing of Motion's. */
const clientInvite = { id: "evt-invite", summary: "Client call", location: "https://us02web.zoom.us/j/81234567890", ...times };

/** As Add to calendar creates it, as Google hands it back. */
const fromEmail = {
  ...emailEventRequest(
    {
      title: "Grupo 21: Bootcamp",
      start: "2026-11-04T07:30:00",
      end: "2026-11-04T08:30:00",
      allDay: false,
      timeZone: "America/New_York",
      meetingLink: REGISTER,
      location: null,
    },
    {
      messageId: "19a2b3c4d5e6f708",
      threadId: "19a2b3c4d5e6f700",
      subject: "Grupo 21: Bootcamp Zoom Registration Link",
      from: "Javier Cortes <jcortes@example.org>",
      date: "Mon, 26 Oct 2026 21:14:05 -0400",
      body: `When: Nov 4, 2026 07:30 AM Eastern Time (US and Canada)\n${REGISTER}`,
    },
  ),
  id: "evt-email",
};

/** A Zoom meeting Motion made itself. */
const motionMeeting = {
  id: "evt-motion",
  summary: "Coaching session",
  ...times,
  extendedProperties: {
    private: {
      [MOTION_EVENT_PRIVATE_KEYS.meetingProvider]: "zoom",
      [MOTION_EVENT_PRIVATE_KEYS.zoomMeetingId]: "999",
      [MOTION_EVENT_PRIVATE_KEYS.zoomJoinUrl]: "https://zoom.us/j/999",
      [MOTION_EVENT_PRIVATE_KEYS.zoomStartUrl]: "https://zoom.us/s/999",
    },
  },
};

/** An event with no video at all. */
const plain = { id: "evt-plain", summary: "Planning", ...times };

function patch(event: { id: string }, body: Record<string, unknown>) {
  getEvent.mockResolvedValue(event);
  return PATCH(new Request(`https://motion.test/api/calendar/events/${event.id}`, { method: "PATCH", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: event.id }),
  });
}

/** A drag in the calendar sends the new times and nothing else. */
const drag = { start: "2026-11-04T08:00:00-05:00", end: "2026-11-04T09:00:00-05:00" };

beforeEach(() => {
  updateEvent.mockReset().mockImplementation(async (id: string, change: { extendedPrivate?: Record<string, string> }) => ({
    id,
    summary: "Updated",
    ...times,
    extendedProperties: { private: change.extendedPrivate },
  }));
  createZoomMeeting.mockReset().mockResolvedValue({ meetingId: "new", joinUrl: "https://zoom.us/j/new", startUrl: "https://zoom.us/s/new" });
  updateZoomMeeting.mockReset();
  deleteZoomMeeting.mockReset();
});

describe("a Zoom meeting Motion didn't make", () => {
  it.each([
    ["a client's invite", clientInvite],
    ["an event added from an email", fromEmail],
  ])("is left alone when %s is dragged", async (_name, event) => {
    const response = await patch(event, drag);

    expect(response.status).toBe(200);
    expect(createZoomMeeting).not.toHaveBeenCalled();
    expect(updateZoomMeeting).not.toHaveBeenCalled();
    expect(deleteZoomMeeting).not.toHaveBeenCalled();
    expect(updateEvent.mock.calls[0][1].location).toBe(event.location);
  });

  it("is left alone when the detail form saves it, though the form says Zoom", async () => {
    const response = await patch(clientInvite, { ...drag, summary: "Client call (moved)", meetingProvider: "zoom" });

    expect(response.status).toBe(200);
    expect(createZoomMeeting).not.toHaveBeenCalled();
  });

  it("keeps an email-added event's markers through a move, so the next move is safe too", async () => {
    await patch(fromEmail, drag);

    expect(updateEvent.mock.calls[0][1].extendedPrivate).toMatchObject({
      [MOTION_EVENT_PRIVATE_KEYS.emailMessageId]: "19a2b3c4d5e6f708",
      [MOTION_EVENT_PRIVATE_KEYS.emailThreadId]: "19a2b3c4d5e6f700",
    });
  });

  it("reads as Zoom, but not as Motion's, so the form can say whose it is", () => {
    expect(mapGoogleCalendarEvent(clientInvite)).toMatchObject({ meetingProvider: "zoom", zoomManaged: false });
    expect(mapGoogleCalendarEvent(fromEmail)).toMatchObject({ meetingProvider: "zoom", zoomManaged: false, location: REGISTER });
    expect(mapGoogleCalendarEvent(motionMeeting)).toMatchObject({ meetingProvider: "zoom", zoomManaged: true });
  });
});

describe("a Zoom meeting Motion makes", () => {
  it("is made when an event is switched to Zoom", async () => {
    const response = await patch(plain, { ...drag, meetingProvider: "zoom" });

    expect(response.status).toBe(200);
    expect(createZoomMeeting).toHaveBeenCalledOnce();
  });

  it("is kept in sync when its event moves", async () => {
    const response = await patch(motionMeeting, drag);

    expect(response.status).toBe(200);
    expect(updateZoomMeeting).toHaveBeenCalledWith("999", expect.objectContaining({ start: drag.start, end: drag.end }));
    expect(createZoomMeeting).not.toHaveBeenCalled();
  });

  it("is deleted when its event is switched to no video", async () => {
    await patch(motionMeeting, { ...drag, meetingProvider: "none" });

    expect(deleteZoomMeeting).toHaveBeenCalledWith("999");
  });
});
