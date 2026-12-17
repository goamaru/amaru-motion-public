import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, messagesGet, attachmentsGet } = vi.hoisted(() => ({
  query: vi.fn(),
  messagesGet: vi.fn(),
  attachmentsGet: vi.fn(),
}));

vi.mock("googleapis", () => {
  class OAuth2 {
    setCredentials() {}
    on() {}
  }
  return {
    google: {
      auth: { OAuth2 },
      gmail: () => ({ users: { messages: { get: messagesGet, attachments: { get: attachmentsGet } } } }),
    },
  };
});
vi.mock("../db", () => ({ query }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
vi.mock("../acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-test"),
  runAsUser: <T,>(_userId: string, work: () => Promise<T>) => work(),
}));

import { getCalendarInvite, invalidateGmailTokenCache } from "../google-gmail";

const ICS = "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:abc-123\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const data = (text: string) => Buffer.from(text, "utf-8").toString("base64url");

/** An Outlook invite: the text, the HTML, and the invitation itself. */
function invite(calendarPart: Record<string, unknown>) {
  return {
    data: {
      id: "m1",
      payload: {
        mimeType: "multipart/mixed",
        parts: [
          {
            mimeType: "multipart/alternative",
            parts: [
              { mimeType: "text/plain", body: { data: data("When: Wednesday, November 4") } },
              { mimeType: "text/html", body: { data: data("<p>When: Wednesday, November 4</p>") } },
              calendarPart,
            ],
          },
        ],
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  query.mockResolvedValue([{ access_token: "a", refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3600 }]);
  invalidateGmailTokenCache();
});

describe("the calendar invitation an email carries", () => {
  it("reads one written into the message", async () => {
    messagesGet.mockResolvedValue(invite({ mimeType: "text/calendar", body: { data: data(ICS) } }));

    expect(await getCalendarInvite("m1")).toBe(ICS);
    expect(attachmentsGet).not.toHaveBeenCalled();
  });

  it("downloads one Gmail keeps as an attachment", async () => {
    messagesGet.mockResolvedValue(invite({ mimeType: "application/ics", filename: "invite.ics", body: { attachmentId: "att-1", size: 900 } }));
    attachmentsGet.mockResolvedValue({ data: { data: data(ICS) } });

    expect(await getCalendarInvite("m1")).toBe(ICS);
    expect(attachmentsGet).toHaveBeenCalledWith({ userId: "me", messageId: "m1", id: "att-1" });
  });

  it("finds none in an ordinary email", async () => {
    messagesGet.mockResolvedValue(invite({ mimeType: "image/png", filename: "logo.png", body: { attachmentId: "att-2", size: 10 } }));

    expect(await getCalendarInvite("m1")).toBeNull();
    expect(attachmentsGet).not.toHaveBeenCalled();
  });
});
