import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Hold, ProposedTime } from "@/lib/types";

const query = vi.fn<(...args: unknown[]) => Promise<unknown[]>>();
const deleteEvent = vi.fn<(id: string) => Promise<void>>();

vi.mock("@/lib/db", () => ({ query: (...args: unknown[]) => query(...args) }));
vi.mock("@/lib/google-calendar", () => ({
  deleteEvent: (id: string) => deleteEvent(id),
  createEvent: vi.fn(),
}));
vi.mock("@/lib/acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-1"),
}));
vi.mock("@/lib/hold-ownership", () => ({
  ensureHoldOwnership: vi.fn().mockResolvedValue(undefined),
}));

import { releaseElapsedHoldSlots } from "@/lib/hold-expiry";

const NOW = new Date("2026-09-01T12:00:00Z");

function slot(
  start: string,
  end: string,
  eventIds: string[],
  extra: Partial<ProposedTime> = {}
): ProposedTime {
  return {
    start,
    end,
    google_event_id: eventIds[0],
    calendar_event_ids: eventIds,
    meeting_mode: "zoom",
    ...extra,
  };
}

function hold(id: string, slots: ProposedTime[]): Hold {
  return {
    id,
    prospect_name: "Kristina Dunmore",
    prospect_email: null,
    proposed_times: slots,
    status: "pending",
    confirmed_time: null,
    google_event_ids: slots.flatMap((s) => s.calendar_event_ids ?? []),
    outreach_channel: "email",
    message_draft: null,
    expires_at: "2026-09-10T21:00:00.000Z",
    source_message_id: null,
    source_thread_id: null,
    source_subject: null,
    created_at: "2026-08-25T12:00:00.000Z",
    updated_at: "2026-08-25T12:00:00.000Z",
  } as Hold;
}

function updateCalls() {
  return query.mock.calls.filter(([sql]) => String(sql).includes("UPDATE holds"));
}

beforeEach(() => {
  query.mockReset();
  deleteEvent.mockReset().mockResolvedValue(undefined);
});

describe("releaseElapsedHoldSlots", () => {
  it("releases only the slots that have passed and keeps the hold pending", async () => {
    const passed = slot("2026-08-31T13:00:00Z", "2026-08-31T13:30:00Z", ["ev-mon"]);
    const future = slot("2026-09-03T13:00:00Z", "2026-09-03T13:30:00Z", ["ev-thu"]);
    query.mockResolvedValueOnce([hold("h1", [passed, future])]).mockResolvedValue([]);

    const result = await releaseElapsedHoldSlots({ now: NOW });

    expect(deleteEvent).toHaveBeenCalledTimes(1);
    expect(deleteEvent).toHaveBeenCalledWith("ev-mon");

    const [, params] = updateCalls()[0] as [string, unknown[]];
    expect(params[0]).toBe("h1");
    expect(JSON.parse(String(params[1]))).toEqual([future]);
    expect(params[2]).toEqual(["ev-thu"]);
    expect(params[3]).toBe("pending");
    expect(params[4]).toBe("2026-09-03T13:30:00.000Z");
    expect(result).toEqual({ scanned: 1, slotsReleased: 1, holdsExpired: 0, failures: [] });
  });

  it("expires the hold once every slot has passed", async () => {
    const a = slot("2026-08-27T13:00:00Z", "2026-08-27T13:30:00Z", ["ev-a"]);
    const b = slot("2026-08-28T13:00:00Z", "2026-08-28T13:30:00Z", ["ev-b"]);
    query.mockResolvedValueOnce([hold("h2", [a, b])]).mockResolvedValue([]);

    const result = await releaseElapsedHoldSlots({ now: NOW });

    expect(deleteEvent.mock.calls.map(([id]) => id).sort()).toEqual(["ev-a", "ev-b"]);
    const [, params] = updateCalls()[0] as [string, unknown[]];
    expect(JSON.parse(String(params[1]))).toEqual([]);
    expect(params[2]).toEqual([]);
    expect(params[3]).toBe("expired");
    expect(params[4]).toBeNull();
    expect(result.holdsExpired).toBe(1);
    expect(result.slotsReleased).toBe(2);
  });

  it("keeps an in-person slot until its travel protection has passed too", async () => {
    // Meeting ended an hour ago, but the return-travel block runs until 13:00Z.
    const inPerson = slot("2026-09-01T10:00:00Z", "2026-09-01T10:30:00Z", ["tr-1", "mt-1", "tr-2"], {
      meeting_mode: "in_person",
      protected_start: "2026-09-01T09:00:00Z",
      protected_end: "2026-09-01T13:00:00Z",
    });
    query.mockResolvedValueOnce([hold("h3", [inPerson])]).mockResolvedValue([]);

    const result = await releaseElapsedHoldSlots({ now: NOW });

    expect(deleteEvent).not.toHaveBeenCalled();
    expect(updateCalls()).toHaveLength(0);
    expect(result.slotsReleased).toBe(0);
  });

  it("tolerates an event Google already deleted", async () => {
    const passed = slot("2026-08-31T13:00:00Z", "2026-08-31T13:30:00Z", ["gone"]);
    query.mockResolvedValueOnce([hold("h4", [passed])]).mockResolvedValue([]);
    deleteEvent.mockRejectedValueOnce(Object.assign(new Error("Not Found"), { code: 404 }));

    const result = await releaseElapsedHoldSlots({ now: NOW });

    expect(updateCalls()).toHaveLength(1);
    expect(result.holdsExpired).toBe(1);
    expect(result.failures).toEqual([]);
  });

  it("leaves the row untouched when Calendar cleanup fails, so the next run retries", async () => {
    const passed = slot("2026-08-31T13:00:00Z", "2026-08-31T13:30:00Z", ["stuck"]);
    query.mockResolvedValueOnce([hold("h5", [passed])]).mockResolvedValue([]);
    deleteEvent.mockRejectedValueOnce(Object.assign(new Error("Backend Error"), { code: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await releaseElapsedHoldSlots({ now: NOW });

    expect(updateCalls()).toHaveLength(0);
    expect(result.failures).toEqual(["h5"]);
    expect(result.slotsReleased).toBe(0);
  });

  it("never auto-releases a slot whose timestamps it cannot read", async () => {
    const broken = slot("not-a-date", "also-not", ["ev-x"]);
    query.mockResolvedValueOnce([hold("h6", [broken])]).mockResolvedValue([]);

    const result = await releaseElapsedHoldSlots({ now: NOW });

    expect(deleteEvent).not.toHaveBeenCalled();
    expect(result.slotsReleased).toBe(0);
  });
});
