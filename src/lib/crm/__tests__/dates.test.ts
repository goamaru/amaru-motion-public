import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// Move the machine out of New York before ../dates builds its formatter. This Mac is in New
// York, so a helper that read the machine's own clock would pass here and fail on Vercel (UTC).
const machineZone = vi.hoisted(() => {
  const before = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  return before;
});
import { timeInNewYork } from "../dates";

afterEach(() => vi.useRealTimers());
afterAll(() => {
  if (machineZone === undefined) delete process.env.TZ;
  else process.env.TZ = machineZone;
});

describe("timeInNewYork", () => {
  // Worked out by hand: New York is 4 hours behind UTC until 1 November 2026
  // (EDT) and 5 hours behind after it (EST). The clock is the 12-hour one with
  // no am or pm, as in "checked 10:42".
  it.each([
    // No leading zero on the hour, and not UTC (13:05).
    ["2026-10-17T13:05:00Z", "9:05"],
    // Winter: a fixed -4 offset would say 11:42.
    ["2026-01-15T15:42:00Z", "10:42"],
    // Afternoon is 5, not 17.
    ["2026-10-17T21:42:00Z", "5:42"],
    // Midnight and noon are both 12, never 0 or 24.
    ["2026-10-17T04:00:00Z", "12:00"],
    ["2026-10-17T16:00:00Z", "12:00"],
    // Minutes keep their zero.
    ["2026-10-17T16:09:00Z", "12:09"],
  ])("reads %s as %s", (instant, clock) => {
    expect(timeInNewYork(new Date(instant))).toBe(clock);
  });

  it("takes an ISO string as well as a Date", () => {
    expect(timeInNewYork("2026-10-17T13:05:00.000Z")).toBe("9:05");
  });

  it("gives the time now when given nothing", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-17T13:05:00Z"));
    expect(timeInNewYork()).toBe("9:05");
  });
});
