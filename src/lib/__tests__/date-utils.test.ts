import { describe, expect, it } from "vitest";
import { validateOrderedDates } from "@/lib/date-utils";

describe("validateOrderedDates", () => {
  const message = "End date must be after start date";

  it("accepts ordered Date objects returned for PostgreSQL timestamps", () => {
    const start = new Date("2026-07-21T00:00:00.000Z");
    const end = new Date("2026-07-22T00:00:00.000Z");

    expect(validateOrderedDates(start, end, message)).toBeNull();
  });

  it("rejects reversed Date objects returned for PostgreSQL timestamps", () => {
    const start = new Date("2026-07-22T00:00:00.000Z");
    const end = new Date("2026-07-21T00:00:00.000Z");

    expect(validateOrderedDates(start, end, message)).toBe(message);
  });

  it("continues to compare date-input strings", () => {
    expect(validateOrderedDates("2026-07-21", "2026-07-22", message)).toBeNull();
  });
});
