import { describe, expect, it } from "vitest";
import { formatStartTimes, isMeal, mealNamedIn, mealStartTimes } from "@/lib/meal-times";

describe("meal times", () => {
  it.each([
    ["can you please offer some dates and times for an inperson lunch?", "lunch"],
    ["Dinner next week?", "dinner"],
    ["a breakfast meeting before work", "breakfast"],
    ["lunchtime works best", "lunch"],
    ["two lunches in November", "lunch"],
  ])("finds the one meal named in %j", (text, meal) => {
    expect(mealNamedIn(text)).toBe(meal);
  });

  it.each([
    "offer some times for a call",
    "lunch or dinner, whichever suits her",
    "dinnerware and launch plans",
    "can we meet after lunch on Tuesday?",
    "before dinner works",
    "a post-lunch call",
    "pre-dinner drinks",
  ])("names no meal when there is none, more than one, or only a time around one: %j", (text) => {
    expect(mealNamedIn(text)).toBeNull();
  });

  it("offers each meal at its usual times, not the earliest open minute", () => {
    expect(mealStartTimes("breakfast", 60)).toEqual(["08:00", "08:30", "09:00"]);
    expect(mealStartTimes("lunch", 60)).toEqual(["12:00", "12:30", "13:00"]);
    expect(mealStartTimes("dinner", 60)).toEqual(["18:30", "19:00", "19:30"]);
  });

  it("keeps lunch at noon when a window starting at 11:30 surrounds it", () => {
    expect(mealStartTimes("lunch", 60, { timeFrom: "11:30", timeTo: "14:00" })).toEqual(["12:00", "12:30", "13:00"]);
    expect(mealStartTimes("lunch", 60, { timeFrom: "12:30", timeTo: "14:00" })).toEqual(["12:30", "13:00"]);
  });

  it("uses the writer's own time when no usual time fits it", () => {
    expect(mealStartTimes("lunch", 60, { timeFrom: "11:30", timeTo: "12:30" })).toEqual(["11:30"]);
    expect(mealStartTimes("lunch", 30, { timeFrom: "11:15", timeTo: "12:15" })).toEqual(["11:15", "11:45"]);
  });

  it("finds nothing when the meal cannot fit the writer's times", () => {
    expect(mealStartTimes("lunch", 60, { timeFrom: "12:00", timeTo: "12:30" })).toEqual([]);
  });

  it("reads times the way people say them", () => {
    expect(formatStartTimes(["12:00", "12:30", "13:00"])).toBe("12:00, 12:30, or 1:00 PM");
    expect(formatStartTimes(["08:00", "08:30", "09:00"])).toBe("8:00, 8:30, or 9:00 AM");
    expect(formatStartTimes(["11:30", "12:00"])).toBe("11:30 AM or 12:00 PM");
    expect(formatStartTimes(["18:30"])).toBe("6:30 PM");
  });

  it("knows the meals by name only", () => {
    expect(isMeal("lunch")).toBe(true);
    expect(isMeal("brunch")).toBe(false);
    expect(isMeal(undefined)).toBe(false);
  });
});
