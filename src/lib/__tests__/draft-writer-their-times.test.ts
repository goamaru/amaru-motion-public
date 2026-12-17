import { beforeEach, describe, expect, it, vi } from "vitest";

const { checkHoldAvailability } = vi.hoisted(() => ({ checkHoldAvailability: vi.fn() }));

vi.mock("@/lib/hold-availability", () => {
  class HoldAvailabilityChanged extends Error {}
  return { checkHoldAvailability, HoldAvailabilityChanged };
});

import { HoldAvailabilityChanged } from "@/lib/hold-availability";
import { checkTheirTimes, usualHoursProblem } from "@/lib/draft-writer/their-times";
import type { Hold } from "@/lib/types";

const TZ = "America/New_York";
const NOW = new Date("2026-12-09T15:00:00Z");
const base = { durationMinutes: 30, meetingMode: "zoom" as const, meal: null, timeZone: TZ, now: NOW, heldForThem: [] };

beforeEach(() => {
  checkHoldAvailability.mockReset();
  checkHoldAvailability.mockResolvedValue(undefined);
});

describe("checkTheirTimes", () => {
  it("a time inside his hours on a clear calendar is free", async () => {
    const [check] = await checkTheirTimes({ ...base, proposed: [{ date: "2026-12-15", time: "14:00" }] });
    expect(check).toEqual({ ref: "P1", start: "2026-12-15T19:00:00.000Z", end: "2026-12-15T19:30:00.000Z", status: "free" });
    expect(checkHoldAvailability).toHaveBeenCalledWith({
      prospect_name: "their time",
      proposed_times: [{ start: "2026-12-15T19:00:00.000Z", end: "2026-12-15T19:30:00.000Z" }],
      meeting_mode: "zoom",
    });
  });

  it("weekends, US days off, early mornings and times under two hours away are outside his usual hours", async () => {
    const results = await checkTheirTimes({
      ...base,
      proposed: [
        { date: "2026-12-12", time: "10:00" },
        { date: "2027-01-18", time: "14:00" },
        { date: "2026-12-15", time: "08:00" },
      ],
    });
    expect(results.map((r) => r.status)).toEqual(["outside_usual_hours", "outside_usual_hours", "outside_usual_hours"]);
    const soon = await checkTheirTimes({
      ...base,
      now: new Date("2026-12-15T13:00:00-05:00"),
      proposed: [{ date: "2026-12-15", time: "14:30" }],
    });
    expect(soon[0].status).toBe("outside_usual_hours");
    expect(checkHoldAvailability).not.toHaveBeenCalled();
  });

  it("a dinner at the time they named counts after 5", async () => {
    const [check] = await checkTheirTimes({ ...base, meal: "dinner", proposed: [{ date: "2026-12-17", time: "19:00" }] });
    expect(check.status).toBe("free");
  });

  it("a meeting on his calendar makes it busy", async () => {
    checkHoldAvailability.mockRejectedValueOnce(new HoldAvailabilityChanged("busy"));
    const [check] = await checkTheirTimes({ ...base, proposed: [{ date: "2026-12-15", time: "14:00" }] });
    expect(check.status).toBe("busy");
  });

  it("other availability errors propagate", async () => {
    checkHoldAvailability.mockRejectedValueOnce(new Error("google down"));
    await expect(checkTheirTimes({ ...base, proposed: [{ date: "2026-12-15", time: "14:00" }] })).rejects.toThrow("google down");
  });

  it("a time Motion holds for them counts as held, with no calendar check", async () => {
    const hold = {
      id: "hold-1",
      status: "pending",
      proposed_times: [
        { start: "2026-12-16T14:00:00.000Z", end: "2026-12-16T14:30:00.000Z" },
        { start: "2026-12-16T15:00:30.000Z", end: "2026-12-16T15:30:00.000Z" },
      ],
    } as unknown as Hold;
    const [check] = await checkTheirTimes({ ...base, heldForThem: [hold], proposed: [{ date: "2026-12-16", time: "10:00" }] });
    expect(check).toMatchObject({ status: "held_for_them", holdId: "hold-1" });
    expect(checkHoldAvailability).not.toHaveBeenCalled();
  });

  it("checks in-person times with the travel hour on each side", async () => {
    await checkTheirTimes({ ...base, meetingMode: "in_person", proposed: [{ date: "2026-12-15", time: "14:00" }] });
    expect(checkHoldAvailability).toHaveBeenCalledWith(expect.objectContaining({ meeting_mode: "in_person" }));
  });

  it("skips proposals without a time and numbers the rest from P1", async () => {
    const results = await checkTheirTimes({
      ...base,
      proposed: [{ date: "2026-12-14", time: null }, { date: "2026-12-15", time: "14:00" }],
    });
    expect(results.map((r) => r.ref)).toEqual(["P1"]);
  });
});

describe("usualHoursProblem", () => {
  const at = (iso: string, mins = 30) => ({ start: new Date(iso), end: new Date(new Date(iso).getTime() + mins * 60_000) });
  const opts = { meal: null, timeZone: TZ, now: NOW };
  it("accepts an end at exactly 17:00", () => {
    expect(usualHoursProblem(at("2026-12-15T21:30:00Z"), opts)).toBeNull();
  });
  it("flags an end after 17:00", () => {
    expect(usualHoursProblem(at("2026-12-15T21:45:00Z"), opts)).toBe("outside_hours");
  });
  it("reports the business-day problem before the hours problem", () => {
    expect(usualHoursProblem(at("2026-12-12T13:00:00Z"), opts)).toBe("not_a_business_day");
  });
});
