import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const { requireAuth, getMessage, getCalendarInvite, createEvent, findEventsByPrivateProperty, findEventsByICalUID, completeAssistantText } =
  vi.hoisted(() => ({
    requireAuth: vi.fn(),
    getMessage: vi.fn(),
    getCalendarInvite: vi.fn(),
    createEvent: vi.fn(),
    findEventsByPrivateProperty: vi.fn(),
    findEventsByICalUID: vi.fn(),
    completeAssistantText: vi.fn(),
  }));

vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/google-gmail", () => ({
  getMessage,
  getCalendarInvite,
  isGoogleApiNotFound: (error: unknown) => (error as { code?: number })?.code === 404,
}));
vi.mock("@/lib/google-calendar", () => ({ createEvent, findEventsByPrivateProperty, findEventsByICalUID }));
vi.mock("@/lib/calendar-busy", () => ({ getSchedulingTimeZone: vi.fn().mockResolvedValue("America/New_York") }));
vi.mock("@/lib/assistant-provider", () => ({ completeAssistantText }));

import { POST } from "@/app/api/email/[messageId]/calendar/route";
import { EMAIL_MESSAGE_ID_KEY, EMAIL_THREAD_ID_KEY } from "@/lib/email-calendar-event";

const REGISTER = "https://us06web.zoom.us/meeting/register/7QSIOZEcQPatKuyURbFMrA";
const MESSAGE_ID = "19a2b3c4d5e6f708";
const THREAD_ID = "19a2b3c4d5e6f700";

const zoomMessage = {
  id: MESSAGE_ID,
  threadId: THREAD_ID,
  subject: "Grupo 21: Bootcamp Zoom Registration Link",
  from: "Javier Cortes <jcortes@example.org>",
  to: "Javier Cortes <jcortes@example.org>",
  date: "Mon, 26 Oct 2026 21:14:05 -0400",
  snippet: "",
  isRead: true,
  body: `You are invited to a Zoom meeting.\nWhen: Nov 4, 2026 07:30 AM Eastern Time (US and Canada)\n\nRegister in advance for this meeting:\n${REGISTER}\n`,
  attachments: [],
};

/** What Google sends back for an event it made or already has. */
function googleEvent(id: string) {
  return {
    id,
    summary: "Grupo 21: Bootcamp",
    htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
    start: { dateTime: "2026-11-04T07:30:00-05:00", timeZone: "America/New_York" },
    end: { dateTime: "2026-11-04T08:30:00-05:00", timeZone: "America/New_York" },
  };
}

function post(messageId = MESSAGE_ID) {
  return POST(new Request(`https://motion.test/api/email/${messageId}/calendar`, { method: "POST" }), {
    params: Promise.resolve({ messageId }),
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-27T14:00:00Z"));
  requireAuth.mockReset().mockResolvedValue(null);
  getMessage.mockReset().mockResolvedValue(zoomMessage);
  getCalendarInvite.mockReset().mockResolvedValue(null);
  createEvent.mockReset().mockResolvedValue(googleEvent("evt-new"));
  findEventsByPrivateProperty.mockReset().mockResolvedValue([]);
  findEventsByICalUID.mockReset().mockResolvedValue([]);
  completeAssistantText.mockReset().mockResolvedValue(
    JSON.stringify({
      found: true,
      title: "Grupo 21: Bootcamp",
      start: "2026-11-04T07:30",
      end: null,
      timeZone: "America/New_York",
      meetingLink: REGISTER,
      location: null,
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("POST /api/email/[messageId]/calendar", () => {
  it("puts the email's event on the calendar and says when it is", async () => {
    const response = await post();

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      status: "added",
      event: {
        id: "evt-new",
        title: "Grupo 21: Bootcamp",
        when: "Wed, Nov 4, 2026 · 7:30–8:30 AM EST",
        htmlLink: "https://www.google.com/calendar/event?eid=evt-new",
      },
    });
    expect(findEventsByPrivateProperty.mock.calls).toEqual([
      [EMAIL_MESSAGE_ID_KEY, MESSAGE_ID],
      [EMAIL_THREAD_ID_KEY, THREAD_ID],
    ]);
    expect(getMessage).toHaveBeenCalledWith(MESSAGE_ID);
    expect(createEvent).toHaveBeenCalledOnce();
    expect(createEvent.mock.calls[0][0]).toMatchObject({
      summary: "Grupo 21: Bootcamp",
      location: REGISTER,
      start: { dateTime: "2026-11-04T07:30:00", timeZone: "America/New_York" },
      end: { dateTime: "2026-11-04T08:30:00", timeZone: "America/New_York" },
      extendedProperties: { private: { [EMAIL_MESSAGE_ID_KEY]: MESSAGE_ID, [EMAIL_THREAD_ID_KEY]: THREAD_ID } },
    });
  });

  it("finds the event already added from this email instead of adding another", async () => {
    findEventsByPrivateProperty.mockImplementation(async (key: string) => (key === EMAIL_MESSAGE_ID_KEY ? [googleEvent("evt-old")] : []));

    const response = await post();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "exists", event: { id: "evt-old", when: "Wed, Nov 4, 2026 · 7:30–8:30 AM EST" } });
    expect(completeAssistantText).not.toHaveBeenCalled();
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("finds the event a reply's quoted invite was already added from, at the same time", async () => {
    // Arturo answered the invite, so the newest message is his reply.
    findEventsByPrivateProperty.mockImplementation(async (key: string) =>
      key === EMAIL_THREAD_ID_KEY ? [{ ...googleEvent("evt-from-invite"), start: { dateTime: "2026-11-04T12:30:00Z" } }] : [],
    );

    const response = await post();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "exists", event: { id: "evt-from-invite" } });
    expect(createEvent).not.toHaveBeenCalled();
  });

  describe("an email carrying a calendar invitation (Outlook, Teams)", () => {
    const outlookInvite = "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:040000008200E00074C5B7101A82E008\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    it("finds the invitation Google already put on the calendar instead of adding a copy", async () => {
      getCalendarInvite.mockResolvedValue(outlookInvite);
      findEventsByICalUID.mockResolvedValue([googleEvent("evt-invite")]);

      const response = await post();

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "exists", event: { id: "evt-invite" } });
      expect(findEventsByICalUID).toHaveBeenCalledWith("040000008200E00074C5B7101A82E008");
      expect(completeAssistantText).not.toHaveBeenCalled();
      expect(createEvent).not.toHaveBeenCalled();
    });

    it("adds nothing from a cancellation", async () => {
      getCalendarInvite.mockResolvedValue(outlookInvite.replace("METHOD:REQUEST", "METHOD:CANCEL"));

      const response = await post();

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "This email cancels a meeting, so there's nothing to add.", code: "cancelled" });
      expect(completeAssistantText).not.toHaveBeenCalled();
      expect(createEvent).not.toHaveBeenCalled();
    });

    it("adds an invitation that isn't on the calendar yet", async () => {
      getCalendarInvite.mockResolvedValue(outlookInvite);

      const response = await post();

      expect(response.status).toBe(201);
      expect(createEvent).toHaveBeenCalledOnce();
    });

    it("still adds the event when the invitation can't be read", async () => {
      getCalendarInvite.mockRejectedValue(new Error("Attachment data is empty"));

      const response = await post();

      expect(response.status).toBe(201);
      expect(console.warn).toHaveBeenCalledWith("[email/calendar] Couldn't read the invitation:", expect.anything());
    });
  });

  it("adds a second event from the same conversation when it's at another time", async () => {
    findEventsByPrivateProperty.mockImplementation(async (key: string) =>
      key === EMAIL_THREAD_ID_KEY ? [{ ...googleEvent("evt-session-1"), start: { dateTime: "2026-10-28T07:30:00-04:00" } }] : [],
    );

    const response = await post();

    expect(response.status).toBe(201);
    expect(createEvent).toHaveBeenCalledOnce();
  });

  it("says so when the email has no date and time, and adds nothing", async () => {
    completeAssistantText.mockResolvedValue('{"found": false}');

    const response = await post();

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "Motion couldn't find a date and time in this email.", code: "no_event" });
    expect(createEvent).not.toHaveBeenCalled();
    // Why is logged for diagnosis; the email isn't.
    expect(console.warn).toHaveBeenCalledWith("[email/calendar] Nothing to add:", "no_event");
  });

  it("says so when the email's time zone can't be placed, rather than guess", async () => {
    completeAssistantText.mockResolvedValue(
      JSON.stringify({ found: true, title: "Call", start: "2026-11-04T09:00", end: null, timeZone: "IST", meetingLink: null, location: null }),
    );

    const response = await post();

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: "Motion couldn't tell which time zone this email means, so it didn't add the event.",
      code: "unknown_zone",
    });
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("asks to try again when the AI can't be reached", async () => {
    completeAssistantText.mockRejectedValue(new Error("OpenRouter error (503)"));

    const response = await post();

    expect(response.status).toBe(502);
    expect((await response.json()).error).toBe("Motion couldn't read this email just now. Try again in a minute.");
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("says the email is gone when Gmail no longer has it", async () => {
    getMessage.mockRejectedValue(Object.assign(new Error("Not Found"), { code: 404 }));

    const response = await post();

    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("This email is no longer in Gmail.");
  });

  it("asks to reconnect Google when its sign-in has expired", async () => {
    findEventsByPrivateProperty.mockRejectedValue(new Error("invalid_grant"));

    const response = await post();

    expect(response.status).toBe(401);
    expect((await response.json()).error).toContain("Reconnect Google");
  });

  it("turns away a message ID that isn't one, before asking Gmail", async () => {
    const response = await post("../../calendar");

    expect(response.status).toBe(400);
    expect(getMessage).not.toHaveBeenCalled();
    expect(findEventsByPrivateProperty).not.toHaveBeenCalled();
  });

  it("does nothing for someone signed out", async () => {
    requireAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));

    const response = await post();

    expect(response.status).toBe(401);
    expect(findEventsByPrivateProperty).not.toHaveBeenCalled();
  });
});
