import { describe, it, expect } from "vitest";
import {
  resolveEventTime,
  resolveEventDate,
  TimeParseError,
} from "@/lib/event-time";

const TZ = "America/New_York";
// A Tuesday, 2026-07-21, 10:00 local.
const NOW = new Date("2026-07-21T14:00:00Z");
const opts = { now: NOW, timeZone: TZ };

describe("resolveEventTime — exact forms", () => {
  it("passes through a bare ISO datetime and attaches the zone", () => {
    const r = resolveEventTime("start_time", "2026-07-22T09:00:00", opts);
    expect(r.dateTime).toBe("2026-07-22T09:00:00");
    expect(r.timeZone).toBe(TZ);
    expect(r.certainty).toBe("exact");
  });

  it("accepts ISO without seconds", () => {
    expect(resolveEventTime("start_time", "2026-07-22T09:00", opts).dateTime)
      .toBe("2026-07-22T09:00:00");
  });

  it("resolves 'tomorrow at 9:00 AM' — the exact string the model emits", () => {
    const r = resolveEventTime("start_time", "tomorrow at 9:00 AM", opts);
    expect(r.dateTime).toBe("2026-07-22T09:00:00");
    expect(r.certainty).toBe("exact");
    expect(r.sourceText).toBe("tomorrow at 9:00 AM");
  });

  it("resolves 'Tomorrow 9:00 AM' (the 9B model's variant)", () => {
    expect(resolveEventTime("start_time", "Tomorrow 9:00 AM", opts).dateTime)
      .toBe("2026-07-22T09:00:00");
  });

  it("resolves 'today 3pm'", () => {
    expect(resolveEventTime("start_time", "today 3pm", opts).dateTime)
      .toBe("2026-07-21T15:00:00");
  });

  it("resolves 24-hour times", () => {
    expect(resolveEventTime("start_time", "tomorrow 14:30", opts).dateTime)
      .toBe("2026-07-22T14:30:00");
  });

  it("resolves an explicit month-name date", () => {
    expect(resolveEventTime("start_time", "July 24 at 2pm", opts).dateTime)
      .toBe("2026-07-24T14:00:00");
  });

  it("resolves a slash date", () => {
    expect(resolveEventTime("start_time", "9/24 3pm", opts).dateTime)
      .toBe("2026-09-24T15:00:00");
  });

  it("treats 12am as 00:00 and 12pm as 12:00", () => {
    expect(resolveEventTime("s", "today 12am", opts).dateTime).toBe("2026-07-21T00:00:00");
    expect(resolveEventTime("s", "today 12pm", opts).dateTime).toBe("2026-07-21T12:00:00");
  });
});

describe("resolveEventTime — ambiguous forms", () => {
  it("resolves 'next Tuesday 2pm' but flags it ambiguous", () => {
    const r = resolveEventTime("start_time", "next Tuesday 2pm", opts);
    expect(r.certainty).toBe("ambiguous");
    expect(r.dateTime).toBe("2026-07-28T14:00:00");
  });

  it("resolves a bare weekday to the soonest future occurrence, flagged ambiguous", () => {
    const r = resolveEventTime("start_time", "Friday 10am", opts);
    expect(r.certainty).toBe("ambiguous");
    expect(r.dateTime).toBe("2026-07-24T10:00:00");
  });

  it("never returns the same weekday as today for a bare weekday", () => {
    const r = resolveEventTime("start_time", "Tuesday 10am", opts);
    expect(r.dateTime).toBe("2026-07-28T10:00:00");
  });
});

describe("resolveEventTime — rejections", () => {
  it("rejects an unparseable string", () => {
    expect(() => resolveEventTime("start_time", "sometime next week", opts))
      .toThrow(TimeParseError);
  });

  it("rejects a date with no time of day", () => {
    expect(() => resolveEventTime("start_time", "tomorrow", opts))
      .toThrow(TimeParseError);
  });

  it("writes an error the model can act on", () => {
    try {
      resolveEventTime("start_time", "whenever", opts);
      throw new Error("should have thrown");
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain("start_time");
      expect(msg).toContain('"whenever"');
      expect(msg).toContain("2026-07-21");
      expect(msg).toContain("America/New_York");
      expect(msg).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    }
  });

  it("rejects empty input", () => {
    expect(() => resolveEventTime("start_time", "   ", opts)).toThrow(TimeParseError);
  });
});

describe("DST correctness", () => {
  // 2026-03-08 is the US spring-forward. Civil arithmetic must not shift the hour.
  it("keeps the wall-clock hour across spring forward", () => {
    const before = new Date("2026-03-07T12:00:00Z");
    const r = resolveEventTime("s", "tomorrow at 9:00 AM", { now: before, timeZone: TZ });
    expect(r.dateTime).toBe("2026-03-08T09:00:00");
  });

  // 2026-11-01 is the US fall-back.
  it("keeps the wall-clock hour across fall back", () => {
    const before = new Date("2026-10-31T12:00:00Z");
    const r = resolveEventTime("s", "tomorrow at 9:00 AM", { now: before, timeZone: TZ });
    expect(r.dateTime).toBe("2026-11-01T09:00:00");
  });
});

describe("resolveEventDate", () => {
  it("resolves date-only input", () => {
    expect(resolveEventDate("deadline", "2026-07-24", opts).date).toBe("2026-07-24");
  });

  it("resolves 'tomorrow' with no time", () => {
    expect(resolveEventDate("deadline", "tomorrow", opts).date).toBe("2026-07-22");
  });

  it("ignores a time of day if one is present", () => {
    expect(resolveEventDate("deadline", "tomorrow at 5pm", opts).date).toBe("2026-07-22");
  });

  it("flags relative weekdays ambiguous", () => {
    expect(resolveEventDate("deadline", "next Friday", opts).certainty).toBe("ambiguous");
  });

  it("rejects garbage", () => {
    expect(() => resolveEventDate("deadline", "soon", opts)).toThrow(TimeParseError);
  });
});
