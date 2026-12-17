import { describe, expect, it } from "vitest";
import { getLocalGreeting } from "@/lib/time-of-day";

function atHour(hour: number): Date {
  const date = new Date(2026, 6, 27, hour, 0, 0);
  return date;
}

describe("getLocalGreeting", () => {
  it("uses the browser's local afternoon instead of the server's timezone", () => {
    expect(getLocalGreeting(atHour(14))).toBe("Good afternoon");
  });

  it("uses clear morning and evening boundaries", () => {
    expect(getLocalGreeting(atHour(11))).toBe("Good morning");
    expect(getLocalGreeting(atHour(17))).toBe("Good evening");
  });
});
