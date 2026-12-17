import { describe, expect, it } from "vitest";
import { zonedDay } from "@/lib/time-zones";

const NY = "America/New_York";

function iso(day: { start: Date; end: Date }) {
  return [day.start.toISOString(), day.end.toISOString()];
}

describe("zonedDay", () => {
  it("bounds the day at the zone's midnights, not the server's", () => {
    const day = zonedDay(new Date("2026-10-07T12:20:00Z"), NY);

    expect(day.key).toBe("2026-10-07");
    expect(iso(day)).toEqual(["2026-10-07T04:00:00.000Z", "2026-10-08T04:00:00.000Z"]);
  });

  it("keeps the evening on the zone's date after UTC has rolled over", () => {
    const day = zonedDay(new Date("2026-10-08T01:30:00Z"), NY); // 9:30 PM EDT

    expect(day.key).toBe("2026-10-07");
    expect(iso(day)).toEqual(["2026-10-07T04:00:00.000Z", "2026-10-08T04:00:00.000Z"]);
  });

  it("gives DST days their 23 and 25 hours", () => {
    const spring = zonedDay(new Date("2026-03-08T17:00:00Z"), NY);
    const fall = zonedDay(new Date("2026-11-01T17:00:00Z"), NY);

    expect(iso(spring)).toEqual(["2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"]);
    expect(iso(fall)).toEqual(["2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"]);
  });

  it("crosses month and year ends", () => {
    const day = zonedDay(new Date("2027-01-01T03:00:00Z"), NY); // 10 PM EST, Dec 31

    expect(day.key).toBe("2026-12-31");
    expect(iso(day)).toEqual(["2026-12-31T05:00:00.000Z", "2027-01-01T05:00:00.000Z"]);
  });
});
