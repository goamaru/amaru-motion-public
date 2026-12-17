import { describe, it, expect } from "vitest";
import { pickNonSelfAttendee, extractMeetCode } from "@/lib/hubspot-calendar-counterparty";

const ME = "arturo@goamaru.com";

describe("pickNonSelfAttendee", () => {
  it("returns the first attendee that isn't the owner", () => {
    expect(pickNonSelfAttendee(["arturo@goamaru.com", "shirley@x.com"], ME)).toBe("shirley@x.com");
  });
  it("is case-insensitive and skips blanks", () => {
    expect(pickNonSelfAttendee(["", "ARTURO@GOAMARU.COM", "s@x.com"], ME)).toBe("s@x.com");
  });
  it("returns null when only the owner is present", () => {
    expect(pickNonSelfAttendee(["arturo@goamaru.com"], ME)).toBeNull();
  });
});

describe("extractMeetCode", () => {
  it("pulls a Google Meet code from the body", () => {
    expect(extractMeetCode("Meeting link\nmeet.google.com/bdh-nznm-jww\nTest your setup")).toBe(
      "bdh-nznm-jww"
    );
  });
  it("returns null when no meet link is present", () => {
    expect(extractMeetCode("no link here")).toBeNull();
  });
});
