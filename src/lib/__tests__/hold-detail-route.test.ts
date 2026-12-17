import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { confirmHoldSlotAsMeeting, deleteEvent, query } = vi.hoisted(() => ({
  confirmHoldSlotAsMeeting: vi.fn(),
  deleteEvent: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({
  requireAuth: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/google-calendar", () => ({ deleteEvent }));
vi.mock("@/lib/hold-confirm", () => ({
  confirmHoldSlotAsMeeting,
  HoldConfirmError: class HoldConfirmError extends Error {},
}));
vi.mock("@/lib/db", () => ({
  query,
  getDatabaseErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Database request failed",
  isDatabaseUnavailableError: () => false,
}));
vi.mock("@/lib/hold-manager", () => ({
  calendarEventIdsForProposedTime: (slot: {
    google_event_id?: string;
    calendar_event_ids?: string[];
  }) => slot.calendar_event_ids ?? (slot.google_event_id ? [slot.google_event_id] : []),
}));
vi.mock("@/lib/acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-1"),
}));
vi.mock("@/lib/hold-ownership", () => ({
  ensureHoldOwnership: vi.fn().mockResolvedValue(undefined),
}));

import { PATCH } from "@/app/api/holds/[id]/route";

const proposedTimes = [
  {
    start: "2026-07-28T14:00:00.000Z",
    end: "2026-07-28T14:30:00.000Z",
    google_event_id: "event-1",
  },
  {
    start: "2026-07-29T15:00:00.000Z",
    end: "2026-07-29T15:30:00.000Z",
    google_event_id: "event-2",
  },
  {
    start: "2026-07-30T16:00:00.000Z",
    end: "2026-07-30T16:30:00.000Z",
    google_event_id: "event-3",
  },
];

function request(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/holds/hold-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const context = { params: Promise.resolve({ id: "hold-1" }) };

beforeEach(() => {
  confirmHoldSlotAsMeeting.mockReset();
  deleteEvent.mockReset();
  query.mockReset();
  confirmHoldSlotAsMeeting.mockResolvedValue({
    provider: "google-meet",
    meetingEventId: "event-2",
    meetingLink: "https://meet.google.com/abc-defg-hij",
    invited: true,
  });
  deleteEvent.mockResolvedValue(undefined);
});

describe("PATCH /api/holds/:id", () => {
  it("keeps the selected time and discards every other calendar hold", async () => {
    query
      .mockResolvedValueOnce([
        {
          id: "hold-1",
          prospect_name: "Jim",
          status: "pending",
          proposed_times: proposedTimes,
          google_event_ids: ["event-1", "event-2", "event-3"],
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "hold-1",
          status: "confirmed",
          proposed_times: [proposedTimes[1]],
          google_event_ids: ["event-2"],
          confirmed_time: proposedTimes[1].start,
        },
      ]);

    const response = await PATCH(
      request({
        status: "confirmed",
        confirmed_time: proposedTimes[1].start,
      }),
      context
    );

    expect(response.status).toBe(200);
    expect(deleteEvent).toHaveBeenCalledTimes(2);
    expect(deleteEvent).toHaveBeenCalledWith("event-1");
    expect(deleteEvent).toHaveBeenCalledWith("event-3");
    expect(deleteEvent).not.toHaveBeenCalledWith("event-2");
    expect(confirmHoldSlotAsMeeting).toHaveBeenCalledTimes(1);
    const [holdArg, slotArg] = confirmHoldSlotAsMeeting.mock.calls[0] as [{ id: string }, { google_event_id: string }];
    expect(holdArg.id).toBe("hold-1");
    expect(slotArg.google_event_id).toBe("event-2");
    // The screen learns what actually happened: invite sent, link minted.
    const body = await response.json();
    expect(body.confirmation).toEqual({
      provider: "google-meet",
      meetingEventId: "event-2",
      meetingLink: "https://meet.google.com/abc-defg-hij",
      invited: true,
    });

    const updateValues = query.mock.calls[1]?.[1] as unknown[];
    expect(updateValues[0]).toBe("confirmed");
    expect(updateValues[1]).toBe(proposedTimes[1].start);
    expect(JSON.parse(updateValues[3] as string)).toEqual([proposedTimes[1]]);
    expect(updateValues[4]).toEqual(["event-2"]);
  });

  it("does not report success or update the ledger when a sibling hold remains", async () => {
    query.mockResolvedValueOnce([
      {
        id: "hold-1",
        prospect_name: "Jim",
        status: "pending",
        proposed_times: proposedTimes,
        google_event_ids: ["event-1", "event-2", "event-3"],
      },
    ]);
    deleteEvent.mockImplementation(async (eventId: string) => {
      if (eventId === "event-3") throw new Error("Google Calendar unavailable");
    });

    const response = await PATCH(
      request({
        status: "confirmed",
        confirmed_time: proposedTimes[1].start,
      }),
      context
    );
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.error).toContain("Could not discard 1 calendar hold");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("does not discard alternatives or update the ledger when confirmation fails", async () => {
    query.mockResolvedValueOnce([
      {
        id: "hold-1",
        prospect_name: "Jim",
        status: "pending",
        proposed_times: proposedTimes,
        google_event_ids: ["event-1", "event-2", "event-3"],
      },
    ]);
    const { HoldConfirmError } = await import("@/lib/hold-confirm");
    confirmHoldSlotAsMeeting.mockRejectedValueOnce(
      new HoldConfirmError("Could not confirm 1 calendar event (Google Calendar unavailable). Nothing was marked complete; retry the action.")
    );

    const response = await PATCH(
      request({
        status: "confirmed",
        confirmed_time: proposedTimes[1].start,
      }),
      context
    );
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.error).toContain("Could not confirm 1 calendar event");
    expect(deleteEvent).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("rejects a time that was not one of the proposed options", async () => {
    query.mockResolvedValueOnce([
      {
        id: "hold-1",
        prospect_name: "Jim",
        status: "pending",
        proposed_times: proposedTimes,
        google_event_ids: ["event-1", "event-2", "event-3"],
      },
    ]);

    const response = await PATCH(
      request({
        status: "confirmed",
        confirmed_time: "2026-08-01T12:00:00.000Z",
      }),
      context
    );

    expect(response.status).toBe(400);
    expect(deleteEvent).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("releases every calendar event and clears tracked IDs when declined", async () => {
    query
      .mockResolvedValueOnce([
        {
          id: "hold-1",
          prospect_name: "Jim",
          status: "pending",
          proposed_times: proposedTimes,
          google_event_ids: ["event-1", "event-2", "event-3"],
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "hold-1",
          status: "declined",
          proposed_times: proposedTimes,
          google_event_ids: [],
        },
      ]);

    const response = await PATCH(request({ status: "declined" }), context);

    expect(response.status).toBe(200);
    expect(deleteEvent.mock.calls.map(([eventId]) => eventId).sort()).toEqual([
      "event-1",
      "event-2",
      "event-3",
    ]);
    const updateValues = query.mock.calls[1]?.[1] as unknown[];
    expect(updateValues[0]).toBe("declined");
    expect(updateValues[4]).toEqual([]);
    expect(updateValues[5]).toBe("user-1");
  });
});
