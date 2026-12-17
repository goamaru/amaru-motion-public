import { describe, expect, it } from "vitest";
import { isUsDayOff, upcomingUsHolidays } from "../us-holidays";

/* "Could you suggest some times after Thanksgiving?" The planner has to know
   which day that is, and where the next working week starts. Dates checked
   against the system calendar (`cal`), not this module. */
describe("US holidays ahead", () => {
  it("lists the year ahead in order, each with the first working day after it", () => {
    expect(upcomingUsHolidays("2026-11-19")).toEqual([
      // The Friday after Thanksgiving is no working day.
      { name: "Thanksgiving", date: "2026-11-26", nextWorkday: "2026-11-30" },
      { name: "Christmas Day", date: "2026-12-25", nextWorkday: "2026-12-28" },
      { name: "New Year's Day", date: "2027-01-01", nextWorkday: "2027-01-04" },
      { name: "Martin Luther King Jr. Day", date: "2027-01-18", nextWorkday: "2027-01-19" },
      { name: "Presidents' Day", date: "2027-02-15", nextWorkday: "2027-02-16" },
      { name: "Memorial Day", date: "2027-05-31", nextWorkday: "2027-06-01" },
      // A Saturday holiday: the weekend follows it.
      { name: "Juneteenth", date: "2027-06-19", nextWorkday: "2027-06-21" },
      // A Sunday holiday is observed on the Monday.
      { name: "Independence Day", date: "2027-07-04", nextWorkday: "2027-07-06" },
      { name: "Labor Day", date: "2027-09-06", nextWorkday: "2027-09-07" },
    ]);
  });

  it("still lists a holiday that falls today", () => {
    expect(upcomingUsHolidays("2026-11-26")[0]).toEqual(
      { name: "Thanksgiving", date: "2026-11-26", nextWorkday: "2026-11-30" });
  });
});

describe("US days off", () => {
  it.each([
    ["2026-11-26", true], // Thanksgiving
    ["2026-11-27", true], // the Friday after it
    ["2027-06-18", true], // Juneteenth falls on a Saturday: observed the Friday before
    ["2027-07-05", true], // July 4th falls on a Sunday: observed the Monday after
    ["2027-12-31", true], // New Year's Day 2028 is a Saturday: observed the Friday before, a year earlier
    ["2026-11-25", false],
    ["2026-11-11", false], // Veterans Day is not on the list
    ["2026-12-24", false],
  ])("counts %s as a day off: %s", (day, off) => {
    expect(isUsDayOff(day)).toBe(off);
  });
});
