import { describe, expect, it } from "vitest";
import {
  extractNewestAuthoredText,
  looksLikeHoldCandidate,
  parseFirstRecipient,
  parseHoldExtraction,
} from "@/lib/hold-discovery";

describe("hold discovery", () => {
  it("prefilters sent mail with scheduling language and an explicit time", () => {
    expect(
      looksLikeHoldCandidate("Meeting", "I can hold Tuesday at 2:30 PM for you.")
    ).toBe(true);
    expect(
      looksLikeHoldCandidate("Meeting", "Would Thursday at 11 AM work for you?")
    ).toBe(true);
    expect(looksLikeHoldCandidate("Meeting", "Let me know what works.")).toBe(false);
  });

  it("rejects booking notices and already-scheduled meetings", () => {
    expect(
      looksLikeHoldCandidate(
        "Appointment booked: 30 Minute Meeting",
        "Appointment booked for Wednesday Jul 29, 2026 from 10am to 10:30am EDT."
      )
    ).toBe(false);
    expect(
      looksLikeHoldCandidate(
        "Welcome to the committee",
        "Our next quarterly session is scheduled for September 17 at 7:00 PM ET."
      )
    ).toBe(false);
  });

  it("ignores scheduling language that only appears in quoted history", () => {
    expect(
      extractNewestAuthoredText(
        "Thanks, I will follow up.\n\nOn Thu, Jul 16, Someone wrote:\nCan you hold Friday at 3 PM?"
      )
    ).toBe("Thanks, I will follow up.");
  });

  it("accepts only bounded future slots from the model", () => {
    const now = new Date("2026-07-17T20:00:00.000Z");
    const parsed = parseHoldExtraction(
      '```json\n{"kind":"hold","slots":[{"start":"2026-07-20T14:00:00-04:00","end":"2026-07-20T14:30:00-04:00"},{"start":"2026-07-10T14:00:00-04:00","end":"2026-07-10T14:30:00-04:00"}],"note":"Explicit offer"}\n```',
      now
    );
    expect(parsed.slots).toEqual([
      {
        start: "2026-07-20T18:00:00.000Z",
        end: "2026-07-20T18:30:00.000Z",
      },
    ]);
    expect(parsed.note).toBe("Explicit offer");
  });

  it("does not turn a classified confirmation into a hold even when it has a slot", () => {
    const parsed = parseHoldExtraction(
      '{"kind":"confirmed","slots":[{"start":"2026-07-29T10:00:00-04:00","end":"2026-07-29T10:30:00-04:00"}],"note":"Appointment booked"}',
      new Date("2026-07-27T12:00:00.000Z")
    );

    expect(parsed).toEqual({ slots: [], note: "Appointment booked" });
  });

  it("derives the first recipient for the calendar label", () => {
    expect(parseFirstRecipient('"Elsa Gomes" <elsa@example.com>, Team <team@example.com>')).toEqual({
      name: "Elsa Gomes",
      email: "elsa@example.com",
    });
  });
});
