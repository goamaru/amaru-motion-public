import { describe, expect, it } from "vitest";
import {
  buildHoldEmailDraft,
  buildHoldEmailOffer,
  formatOption,
  HoldEmailValidationError,
  normalizeBookingLink,
} from "@/lib/hold-email";

const slots = [
  {
    start: "2026-07-20T15:00:00.000Z",
    end: "2026-07-20T15:45:00.000Z",
  },
  {
    start: "2026-07-21T17:00:00.000Z",
    end: "2026-07-21T17:45:00.000Z",
  },
  {
    start: "2026-07-22T19:30:00.000Z",
    end: "2026-07-22T20:15:00.000Z",
  },
];

describe("hold email", () => {
  it("normalizes a calendar link without a protocol", () => {
    expect(normalizeBookingLink("cal.example.com/arturo")).toBe(
      "https://cal.example.com/arturo"
    );
  });

  it("writes an email with exactly three options and the required fallback", () => {
    const draft = buildHoldEmailDraft({
      prospectName: "Jane Smith",
      slots,
      durationMinutes: 45,
      bookingLink: "https://cal.example.com/arturo",
      senderName: "Arturo Natella",
    });

    expect(draft).toContain("Hi Jane,");
    expect(draft).toContain("These three 45-minute times work on my end.");
    expect(draft).toContain("• Monday, July 20 from 11:00 AM to 11:45 AM EDT");
    expect(draft).toContain("• Tuesday, July 21 from 1:00 PM to 1:45 PM EDT");
    expect(draft).toContain("• Wednesday, July 22 from 3:30 PM to 4:15 PM EDT");
    expect(draft).toContain("Which one works for you?");
    expect(draft).toContain(
      "If none of them fit, pick any open time on my calendar at https://cal.example.com/arturo"
    );
    expect(draft).toMatch(/Best,\nArturo Natella$/);
  });

  // The comparison page finds held times written this way, so the line is pinned.
  it("writes each option as formatOption's bullet line", () => {
    expect(slots.map((slot) => formatOption(slot, "America/New_York"))).toEqual([
      "• Monday, July 20 from 11:00 AM to 11:45 AM EDT",
      "• Tuesday, July 21 from 1:00 PM to 1:45 PM EDT",
      "• Wednesday, July 22 from 3:30 PM to 4:15 PM EDT",
    ]);
  });

  it("uses one-hour language for a 60-minute meeting", () => {
    const hourSlots = slots.map((slot) => ({
      start: slot.start,
      end: new Date(new Date(slot.start).getTime() + 60 * 60 * 1000).toISOString(),
    }));
    const draft = buildHoldEmailDraft({
      prospectName: "Jane",
      slots: hourSlots,
      durationMinutes: 60,
      bookingLink: "https://cal.example.com/arturo",
      senderName: "Arturo",
    });

    expect(draft).toContain("These three one-hour times work on my end.");
  });

  it("identifies an in-person offer without exposing travel protection", () => {
    const draft = buildHoldEmailDraft({
      prospectName: "Jane",
      slots,
      durationMinutes: 45,
      bookingLink: "https://cal.example.com/arturo",
      senderName: "Arturo",
      meetingMode: "in_person",
    });

    expect(draft).toContain("I'd like to find a time for us to meet in person. These three 45-minute times work on my end.");
    expect(draft).not.toMatch(/travel|protected|buffer/i);
  });

  it("requires three slots and a valid calendar link", () => {
    expect(() =>
      buildHoldEmailDraft({
        prospectName: "Jane",
        slots: slots.slice(0, 2),
        durationMinutes: 30,
        bookingLink: "https://cal.example.com/arturo",
        senderName: "Arturo",
      })
    ).toThrow("Exactly three dates and times are required");

    expect(() => normalizeBookingLink("not a link")).toThrow(
      HoldEmailValidationError
    );
  });
});

it("offers the three times in his voice, with no colons outside the clock times", () => {
  const text = buildHoldEmailOffer({ prospectName: "Jane", slots, durationMinutes: 30, bookingLink: "https://cal.example.com/arturo", senderName: "Arturo" });
  expect(text).toBe([
    "I'd like to find a time for us to meet. These three 30-minute times work on my end.",
    "",
    "• Monday, July 20 from 11:00 AM to 11:45 AM EDT",
    "• Tuesday, July 21 from 1:00 PM to 1:45 PM EDT",
    "• Wednesday, July 22 from 3:30 PM to 4:15 PM EDT",
    "",
    "Which one works for you?",
    "",
    "If none of them fit, pick any open time on my calendar at https://cal.example.com/arturo",
  ].join("\n"));
  expect(text.replace(/\d:\d\d/g, "").replace(/https?:\/\/\S+/g, "")).not.toContain(":");
});

it("with a contextual opening skips the meet sentence, and in person says so", () => {
  const text = buildHoldEmailOffer({ prospectName: "Jane", slots, durationMinutes: 30, bookingLink: "", optionalBookingLink: true, senderName: "Arturo", contextualOpening: true, meetingMode: "in_person" });
  expect(text.split("\n")[0]).toBe("These three 30-minute times work on my end to meet in person.");
});

it("without a link ends with the question", () => {
  const text = buildHoldEmailOffer({ prospectName: "Jane", slots, durationMinutes: 30, bookingLink: "", optionalBookingLink: true, senderName: "Arturo" });
  expect(text.endsWith("Which one works for you?")).toBe(true);
});

it("labels offers in the calendar's actual time zone", () => {
  const draft = buildHoldEmailDraft({ prospectName: "Maya", slots, durationMinutes: 45, bookingLink: "https://example.test/book", senderName: "Arturo", timeZone: "America/Los_Angeles" });
  expect(draft).toContain("8:00 AM to 8:45 AM PDT");
  expect(draft).not.toContain(" EDT");
});
