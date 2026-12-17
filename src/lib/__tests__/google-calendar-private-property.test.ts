import { beforeEach, describe, expect, it, vi } from "vitest";

const { list } = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock("googleapis", () => {
  class OAuth2 {
    setCredentials() {}
    on() {}
  }
  return { google: { auth: { OAuth2 }, calendar: () => ({ events: { list } }) } };
});
vi.mock("../acting-user", () => ({ requireActingUserId: vi.fn().mockResolvedValue("user-test") }));
vi.mock("../google-account-tokens", () => ({
  readGoogleAccountTokens: vi.fn().mockResolvedValue({ access_token: "a", refresh_token: "r", expires_at: 4_102_444_800 }),
  writeGoogleAccessToken: vi.fn(),
}));

import { findEventsByICalUID, findEventsByPrivateProperty } from "../google-calendar";

beforeEach(() => {
  list.mockReset();
});

describe("finding events by Motion's private marker", () => {
  it("asks Google for the marker, and keeps only events that really carry it", async () => {
    list.mockResolvedValue({
      data: {
        items: [
          { id: "match", extendedProperties: { private: { amaru_email_message_id: "m1" } } },
          // Were Google ever to ignore the filter, these must not pass for a match.
          { id: "other", extendedProperties: { private: { amaru_email_message_id: "m2" } } },
          { id: "unmarked" },
        ],
      },
    });

    const found = await findEventsByPrivateProperty("amaru_email_message_id", "m1");

    expect(found.map((event) => event.id)).toEqual(["match"]);
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ calendarId: "primary", privateExtendedProperty: ["amaru_email_message_id=m1"] }),
    );
  });
});

describe("finding an invitation's event", () => {
  it("asks Google by the invitation's ID, and leaves out a cancelled copy", async () => {
    list.mockResolvedValue({
      data: {
        items: [
          { id: "accepted", iCalUID: "abc-123", status: "confirmed" },
          { id: "called-off", iCalUID: "abc-123", status: "cancelled" },
          { id: "other", iCalUID: "zzz-999", status: "confirmed" },
        ],
      },
    });

    const found = await findEventsByICalUID("abc-123");

    expect(found.map((event) => event.id)).toEqual(["accepted"]);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "primary", iCalUID: "abc-123" }));
  });
});
