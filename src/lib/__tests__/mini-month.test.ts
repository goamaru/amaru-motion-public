import { describe, expect, it } from "vitest";
import {
  buildMiniMonthGrid,
  dateFromKey,
  dateKey,
  shiftMonth,
} from "@/lib/mini-month";

describe("buildMiniMonthGrid", () => {
  it("always lays out six Sunday-first rows of seven", () => {
    // September 2026 starts on a Tuesday.
    const grid = buildMiniMonthGrid(new Date(2026, 8, 15));
    expect(grid).toHaveLength(6);
    expect(grid.every((row) => row.length === 7)).toBe(true);
    expect(grid[0][0].date.getDay()).toBe(0);
    // Aug 30 leads in; Sept 1 is the third cell.
    expect(grid[0][0].key).toBe("2026-08-30");
    expect(grid[0][2].key).toBe("2026-09-01");
    expect(grid[0][2].inMonth).toBe(true);
    expect(grid[0][0].inMonth).toBe(false);
  });

  it("marks trailing overflow days as outside the month", () => {
    const grid = buildMiniMonthGrid(new Date(2026, 8, 1));
    const last = grid[5][6];
    expect(last.inMonth).toBe(false);
    expect(last.date.getMonth()).toBe(9); // October
  });
});

describe("shiftMonth", () => {
  it("rolls across the year boundary in both directions", () => {
    expect(dateKey(shiftMonth(new Date(2026, 11, 20), 1))).toBe("2027-01-01");
    expect(dateKey(shiftMonth(new Date(2026, 0, 20), -1))).toBe("2025-12-01");
  });
});

describe("dateKey / dateFromKey", () => {
  it("round-trips a local date", () => {
    const date = new Date(2026, 8, 7);
    expect(dateKey(date)).toBe("2026-09-07");
    expect(dateFromKey("2026-09-07")?.getTime()).toBe(date.getTime());
  });

  it("rejects malformed keys", () => {
    expect(dateFromKey("9/7/2026")).toBeNull();
    expect(dateFromKey("")).toBeNull();
  });
});
