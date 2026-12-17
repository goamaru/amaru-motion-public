import { beforeEach, describe, expect, it, vi } from "vitest";
import type { calendar_v3 } from "googleapis";
import type { Hold } from "@/lib/types";

const { query, listEvents, deleteEvent } = vi.hoisted(() => ({
  query: vi.fn(),
  listEvents: vi.fn(),
  deleteEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/google-calendar", () => ({ listEvents, deleteEvent }));
vi.mock("@/lib/acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-1"),
}));
vi.mock("@/lib/hold-ownership", () => ({
  ensureHoldOwnership: vi.fn().mockResolvedValue(undefined),
}));

import { findProspectMeeting, reconcileConfirmedHolds } from "@/lib/hold-reconcile";

const NOW = new Date("2026-09-01T12:00:00Z");

function hold(overrides: Partial<Hold> = {}): Hold {
  return {
    id: "h1",
    prospect_name: "Kristina Dunmore",
    prospect_email: "Kristina.Dunmore@gmail.com",
    proposed_times: [
      { start: "2026-09-08T14:00:00.000Z", end: "2026-09-08T14:30:00.000Z", google_event_id: "hold-a", calendar_event_ids: ["hold-a"], meeting_mode: "zoom" },
      { start: "2026-09-09T14:00:00.000Z", end: "2026-09-09T14:30:00.000Z", google_event_id: "hold-b", calendar_event_ids: ["hold-b"], meeting_mode: "zoom" },
      { start: "2026-09-10T14:00:00.000Z", end: "2026-09-10T14:30:00.000Z", google_event_id: "hold-c", calendar_event_ids: ["hold-c"], meeting_mode: "zoom" },
    ],
    status: "pending",
    confirmed_time: null,
    google_event_ids: ["hold-a", "hold-b", "hold-c"],
    outreach_channel: "email",
    message_draft: null,
    expires_at: "2026-09-10T14:30:00.000Z",
    created_at: "2026-08-28T12:00:00.000Z",
    updated_at: "2026-08-28T12:00:00.000Z",
    ...overrides,
  } as Hold;
}

function event(
  id: string,
  start: string,
  end: string,
  attendees: string[] = [],
  extra: Partial<calendar_v3.Schema$Event> = {}
): calendar_v3.Schema$Event {
  return {
    id,
    summary: "Meeting",
    start: { dateTime: start },
    end: { dateTime: end },
    attendees: attendees.map((email) => ({ email })),
    ...extra,
  };
}

const ON_SLOT_B = event("real-1", "2026-09-09T14:00:00.000Z", "2026-09-09T14:30:00.000Z", ["kristina.dunmore@gmail.com", "arturo@goamaru.com"]);

beforeEach(() => {
  query.mockReset();
  listEvents.mockReset();
  deleteEvent.mockReset().mockResolvedValue(undefined);
});

describe("findProspectMeeting", () => {
  it("finds the prospect's meeting on one of the offered slots, case-insensitively", () => {
    const match = findProspectMeeting([ON_SLOT_B], hold());
    expect(match?.event.id).toBe("real-1");
    expect(match?.slot?.google_event_id).toBe("hold-b");
  });

  it("ignores the hold's own events, cancelled events, and other people's meetings", () => {
    const events = [
      event("hold-b", "2026-09-09T14:00:00.000Z", "2026-09-09T14:30:00.000Z", ["kristina.dunmore@gmail.com"]),
      event("x", "2026-09-09T14:00:00.000Z", "2026-09-09T14:30:00.000Z", ["kristina.dunmore@gmail.com"], { status: "cancelled" }),
      event("y", "2026-09-09T15:00:00.000Z", "2026-09-09T15:30:00.000Z", ["someone@else.com"]),
    ];
    expect(findProspectMeeting(events, hold())).toBeNull();
  });

  it("still matches a booking made at a time that was never offered", () => {
    const elsewhere = event("real-2", "2026-09-15T18:00:00.000Z", "2026-09-15T18:30:00.000Z", ["kristina.dunmore@gmail.com"]);
    const match = findProspectMeeting([elsewhere], hold());
    expect(match?.event.id).toBe("real-2");
    expect(match?.slot).toBeNull();
  });

  it("needs a prospect email to match anything", () => {
    expect(findProspectMeeting([ON_SLOT_B], hold({ prospect_email: null }))).toBeNull();
  });
});

describe("reconcileConfirmedHolds", () => {
  it("adopts the real meeting: releases every hold block and points the ledger at it", async () => {
    query.mockResolvedValueOnce([hold()]).mockResolvedValue([]);
    listEvents.mockResolvedValue([ON_SLOT_B]);

    const result = await reconcileConfirmedHolds({ now: NOW });

    expect(deleteEvent.mock.calls.map(([id]) => id).sort()).toEqual(["hold-a", "hold-b", "hold-c"]);
    const update = query.mock.calls.find(([sql]) => String(sql).includes("UPDATE holds"));
    const params = update?.[1] as unknown[];
    expect(params[0]).toBe("h1");
    expect(params[1]).toBe("2026-09-09T14:00:00.000Z");
    const [adopted] = JSON.parse(String(params[2]));
    expect(adopted.google_event_id).toBe("real-1");
    expect(adopted.calendar_event_ids).toEqual([]);
    // The row tracks no events of its own any more: discarding it can never
    // delete the user's real meeting.
    expect(params[3]).toEqual([]);
    expect(result).toEqual({ scanned: 1, adopted: 1, failures: [] });

    // The search window reached past the last slot for out-of-slot bookings.
    const [rangeStart, rangeEnd] = listEvents.mock.calls[0] as [Date, Date];
    expect(rangeStart.getTime()).toBeLessThan(NOW.getTime());
    expect(rangeEnd.getTime()).toBeGreaterThan(Date.parse("2026-09-10T14:30:00.000Z"));
  });

  it("leaves a hold alone when the prospect has not booked", async () => {
    query.mockResolvedValueOnce([hold()]).mockResolvedValue([]);
    listEvents.mockResolvedValue([event("other", "2026-09-09T14:00:00.000Z", "2026-09-09T14:30:00.000Z", ["nobody@x.com"])]);

    const result = await reconcileConfirmedHolds({ now: NOW });

    expect(deleteEvent).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([sql]) => String(sql).includes("UPDATE holds"))).toBe(false);
    expect(result.adopted).toBe(0);
  });

  it("keeps the row pending when releasing the blocks fails, so the next run retries", async () => {
    query.mockResolvedValueOnce([hold()]).mockResolvedValue([]);
    listEvents.mockResolvedValue([ON_SLOT_B]);
    deleteEvent.mockRejectedValue(Object.assign(new Error("Backend Error"), { code: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await reconcileConfirmedHolds({ now: NOW });

    expect(query.mock.calls.some(([sql]) => String(sql).includes("UPDATE holds"))).toBe(false);
    expect(result.failures).toEqual(["h1"]);
  });
});
