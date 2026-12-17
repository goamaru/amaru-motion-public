import { describe, expect, it } from "vitest";
import { INTRO_STAGES, effectiveStage, introStatus, stageRank, statusLabel, type IntroFacts } from "../intro-status";

const base: IntroFacts = {
  stage: "offered",
  offeredOn: "2026-10-20",
  introducedOn: null,
  metOn: null,
  thanked: null,
  thankedOn: null,
  metAt: null,
  contactAt: null,
  thanksAt: null,
  introducerInMeeting: false,
};

describe("introStatus", () => {
  it("shows the stage when nothing else has happened", () => {
    expect(introStatus(base)).toEqual({ key: "offered", date: "2026-10-20" });
    expect(introStatus({ ...base, stage: "asking" }).key).toBe("asking");
    expect(introStatus({ ...base, stage: "asked" }).key).toBe("asked");
  });
  it("is Introduced on the stage or on any contact that counts", () => {
    expect(introStatus({ ...base, stage: "introduced", introducedOn: "2026-11-02" })).toEqual({ key: "introduced", date: "2026-11-02" });
    expect(introStatus({ ...base, contactAt: "2026-11-03T15:00:00Z" })).toEqual({ key: "introduced", date: "2026-11-03" });
  });
  it("owes a thank-you once they have met", () => {
    expect(introStatus({ ...base, metAt: "2026-11-09T16:00:00Z" })).toEqual({ key: "thank_owed", date: "2026-11-09" });
  });
  it("counts his email to the introducer after the meeting as the thank-you", () => {
    expect(introStatus({ ...base, metAt: "2026-11-09T16:00:00Z", thanksAt: "2026-11-12T14:00:00Z" })).toEqual({ key: "thanked", date: "2026-11-12" });
  });
  it("counts the introducer being in the meeting as thanked", () => {
    expect(introStatus({ ...base, metAt: "2026-11-09T16:00:00Z", introducerInMeeting: true })).toEqual({ key: "thanked", date: "2026-11-09" });
  });
  it("keeps 'not yet' owed whatever was sent, and 'yes' thanked whatever wasn't", () => {
    expect(introStatus({ ...base, metAt: "2026-11-09T16:00:00Z", thanksAt: "2026-11-12T14:00:00Z", thanked: "no" }).key).toBe("thank_owed");
    expect(introStatus({ ...base, thanked: "yes", thankedOn: "2026-11-10" })).toEqual({ key: "thanked", date: "2026-11-10" });
  });
  it("gives 'not yet' no effect on a line that hasn't met", () => {
    expect(introStatus({ ...base, thanked: "no" })).toEqual({ key: "offered", date: "2026-10-20" });
    expect(introStatus({ ...base, stage: "asking", thanked: "no" }).key).toBe("asking");
    expect(introStatus({ ...base, stage: "introduced", introducedOn: "2026-11-02", thanked: "no" })).toEqual({
      key: "introduced",
      date: "2026-11-02",
    });
    expect(introStatus({ ...base, contactAt: "2026-11-03T15:00:00Z", thanked: "no" }).key).toBe("introduced");
    // Once they meet, it is owed.
    expect(introStatus({ ...base, metAt: "2026-11-09T16:00:00Z", thanked: "no" }).key).toBe("thank_owed");
  });
  it("prefers the day he marked they met", () => {
    expect(introStatus({ ...base, stage: "met", metOn: "2026-11-08", metAt: "2026-11-08T05:00:00Z" }).date).toBe("2026-11-08");
  });
  it("reads a line marked Met for a day that hasn't come as Introduced", () => {
    // The store gives no metAt until the day comes.
    expect(introStatus({ ...base, stage: "met", introducedOn: "2026-11-02" })).toEqual({ key: "introduced", date: "2026-11-02" });
    expect(introStatus({ ...base, stage: "met" })).toEqual({ key: "introduced", date: null });
  });
  it("says which stage a status implies", () => {
    expect(effectiveStage("offered", { key: "thanked", date: "2026-11-12" })).toBe("met");
    expect(effectiveStage("introduced", { key: "thank_owed", date: null })).toBe("met");
    expect(effectiveStage("offered", { key: "introduced", date: null })).toBe("introduced");
    expect(effectiveStage("met", { key: "introduced", date: null })).toBe("introduced");
    expect(effectiveStage("asking", { key: "asking", date: null })).toBe("asking");
    expect(effectiveStage("asked", { key: "asked", date: null })).toBe("asked");
    expect(effectiveStage("offered", { key: "offered", date: "2026-10-20" })).toBe("offered");
  });
  it("ranks asked below offered", () => {
    expect(INTRO_STAGES.map(stageRank)).toEqual([1, 0, 2, 3, 4]);
  });
  it("words each status", () => {
    expect(statusLabel({ key: "thank_owed", date: "2026-11-09" }, "Toni")).toBe("Met · thank Toni");
    expect(statusLabel({ key: "asking", date: null }, "Paul")).toBe("Paul is asking");
    expect(statusLabel({ key: "asked", date: "2026-11-05" }, "Toni")).toBe("You asked");
    expect(statusLabel({ key: "offered", date: "2026-10-20" }, "Toni")).toBe("Offered Oct 20");
    expect(statusLabel({ key: "introduced", date: null }, "Wendy")).toBe("Introduced");
    expect(statusLabel({ key: "thanked", date: "2026-11-12" }, "Toni")).toBe("Thanked Nov 12");
  });
});
