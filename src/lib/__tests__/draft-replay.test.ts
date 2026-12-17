import { afterEach, describe, expect, it, vi } from "vitest";

const { requireActingUserId, query, insert, list, getOpenSlotsForDay } = vi.hoisted(() => ({
  requireActingUserId: vi.fn(async () => {
    throw new Error("Google must never be reached in a replay");
  }),
  query: vi.fn(),
  insert: vi.fn(),
  list: vi.fn(),
  getOpenSlotsForDay: vi.fn(),
}));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId }));
vi.mock("../acting-user", () => ({ requireActingUserId }));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("googleapis", () => ({
  google: { calendar: () => ({ events: { insert, list } }), auth: { OAuth2: class { on() {} setCredentials() {} } } },
}));
vi.mock("@/lib/hold-ownership", () => ({ ensureHoldOwnership: vi.fn() }));
vi.mock("../calendar-busy", () => ({ getOpenSlotsForDay }));

import { currentTime, eventsKnownAt, replayContext, runReplay } from "../draft-replay";
import { listEvents } from "../google-calendar";
import { createCalendarHold } from "../hold-manager";
import { checkHoldAvailability } from "../hold-availability";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("draft replay context", () => {
  it("is the replay date inside a replay and the clock outside", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-09T15:00:00Z"));
    expect(currentTime().toISOString()).toBe("2026-12-09T15:00:00.000Z");
    expect(replayContext()).toBeUndefined();
    await runReplay({ asOf: new Date("2026-10-27T14:00:00Z") }, async () => {
      await Promise.resolve();
      expect(currentTime().toISOString()).toBe("2026-10-27T14:00:00.000Z");
      currentTime().setFullYear(2000);
      expect(currentTime().toISOString()).toBe("2026-10-27T14:00:00.000Z");
    });
  });

  it("keeps only events created by the replay date", () => {
    const events = [
      { id: "a", created: "2026-10-26T10:00:00Z" },
      { id: "b", created: "2026-10-28T10:00:00Z" },
      { id: "c" },
    ];
    expect(eventsKnownAt(events, new Date("2026-10-27T14:00:00Z")).map((e) => e.id)).toEqual(["a", "c"]);
  });

  it("reads a made-up calendar instead of Google's", async () => {
    const calendar = [
      { id: "dec15", start: { dateTime: "2026-12-15T10:00:00-05:00" }, end: { dateTime: "2026-12-15T11:00:00-05:00" } },
      { id: "dec16", start: { dateTime: "2026-12-16T10:00:00-05:00" }, end: { dateTime: "2026-12-16T11:00:00-05:00" } },
      { id: "allday15", start: { date: "2026-12-15" }, end: { date: "2026-12-16" } },
      { id: "allday14", start: { date: "2026-12-14" }, end: { date: "2026-12-15" } },
    ];
    const events = await runReplay({ asOf: new Date("2026-12-09T12:00:00Z"), calendar }, () =>
      listEvents(new Date("2026-12-15T09:00:00-05:00"), new Date("2026-12-15T17:00:00-05:00"))
    );
    expect(events.map((e) => e.id)).toEqual(["dec15", "allday15"]);
    expect(requireActingUserId).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it("holds nothing in a replay", async () => {
    const slot = { start: "2026-10-29T14:00:00.000Z", end: "2026-10-29T14:30:00.000Z" };
    const asOf = new Date("2026-10-27T14:00:00Z");
    const hold = await runReplay({ asOf }, () =>
      createCalendarHold({ prospect_name: "Dana Whitfield", proposed_times: [slot] })
    );
    expect(hold.id).toMatch(/^dry-run-/);
    expect(hold.status).toBe("pending");
    expect(hold.proposed_times).toEqual([slot]);
    expect(hold.google_event_ids).toEqual([]);
    expect(hold.created_at).toBe(asOf.toISOString());
    expect(hold.updated_at).toBe(asOf.toISOString());
    expect(query).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("still validates a dry-run hold", async () => {
    await runReplay({ asOf: new Date("2026-10-27T14:00:00Z") }, async () => {
      await expect(createCalendarHold({ prospect_name: " ", proposed_times: [] })).rejects.toThrow("prospect_name");
    });
  });

  it("judges a time passed against the replay date", async () => {
    getOpenSlotsForDay.mockResolvedValue({
      slots: [{ startIso: "2026-10-29T13:00:00Z", endIso: "2026-10-29T16:00:00Z" }],
    });
    const input = {
      prospect_name: "Dana",
      proposed_times: [{ start: "2026-10-29T14:00:00Z", end: "2026-10-29T14:30:00Z" }],
    };
    await runReplay({ asOf: new Date("2026-10-27T14:00:00Z") }, async () => {
      await expect(checkHoldAvailability(input)).resolves.toBeUndefined();
    });
  });
});
