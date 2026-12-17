import { describe, expect, it } from "vitest";
import { formatDueLabel, formatCompletedLabel } from "@/lib/date-utils";

// `now` is injectable so these assertions don't drift with the wall clock.
const NOW = new Date(2026, 6, 20, 14, 30); // Mon Jul 20 2026, 14:30 local

describe("formatDueLabel", () => {
  it("says today for a deadline dated today", () => {
    expect(formatDueLabel("2026-07-20", NOW)).toBe("today");
  });

  it("counts forward for future deadlines", () => {
    expect(formatDueLabel("2026-07-21", NOW)).toBe("+1d");
    expect(formatDueLabel("2026-07-27", NOW)).toBe("+7d");
  });

  it("counts backward for overdue deadlines", () => {
    expect(formatDueLabel("2026-07-19", NOW)).toBe("-1d");
    expect(formatDueLabel("2026-07-13", NOW)).toBe("-7d");
  });

  it("compares whole days, ignoring the time of day", () => {
    // A deadline "today" must not flip to overdue just because it is 14:30.
    expect(formatDueLabel("2026-07-20T00:00:00Z", new Date(2026, 6, 20, 23, 59))).toBe("today");
  });

  it("returns empty string for missing or unparseable input", () => {
    expect(formatDueLabel(null, NOW)).toBe("");
    expect(formatDueLabel(undefined, NOW)).toBe("");
    expect(formatDueLabel("", NOW)).toBe("");
    expect(formatDueLabel("not-a-date", NOW)).toBe("");
  });
});

describe("formatCompletedLabel", () => {
  it("uses today and yesterday for the recent past", () => {
    expect(formatCompletedLabel("2026-07-20T09:00:00", NOW)).toBe("today");
    expect(formatCompletedLabel("2026-07-19T09:00:00", NOW)).toBe("yesterday");
  });

  it("counts days within the last week", () => {
    expect(formatCompletedLabel("2026-07-17T09:00:00", NOW)).toBe("3d ago");
    expect(formatCompletedLabel("2026-07-14T09:00:00", NOW)).toBe("6d ago");
  });

  it("switches to a calendar date once it is a week old", () => {
    // "37d ago" is noise; a date is what you actually scan for.
    expect(formatCompletedLabel("2026-07-13T09:00:00", NOW)).toBe("Jul 13");
    expect(formatCompletedLabel("2026-04-02T09:00:00", NOW)).toBe("Apr 2");
  });

  it("returns empty string for missing or unparseable input", () => {
    expect(formatCompletedLabel(null, NOW)).toBe("");
    expect(formatCompletedLabel(undefined, NOW)).toBe("");
    expect(formatCompletedLabel("", NOW)).toBe("");
    expect(formatCompletedLabel("not-a-date", NOW)).toBe("");
  });
});
