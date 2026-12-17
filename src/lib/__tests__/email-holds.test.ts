import { describe, expect, it } from "vitest";
import {
  holdDraftWithSignature,
  holdRecipientFromHeader,
} from "@/lib/email-holds";

describe("holdRecipientFromHeader", () => {
  it("prefills the first named recipient", () => {
    expect(
      holdRecipientFromHeader(
        'Jane Smith <jane@example.com>, "Taylor, Morgan" <taylor@example.com>'
      )
    ).toEqual({ name: "Jane Smith", email: "jane@example.com" });
  });

  it("derives a readable name from a bare email address", () => {
    expect(holdRecipientFromHeader("jane.smith@example.com")).toEqual({
      name: "Jane Smith",
      email: "jane.smith@example.com",
    });
  });

  it("returns blank values for an empty recipient header", () => {
    expect(holdRecipientFromHeader("  ")).toEqual({ name: "", email: "" });
  });

  // Some senders leave the comma in a display name unquoted, so the header
  // splits there; the pieces before the address are still part of its name.
  it("keeps an unquoted \"Last, First\" name with its address", () => {
    expect(
      holdRecipientFromHeader("Varga, Aaron <a.varga@example.com>")
    ).toEqual({ name: "Aaron Varga", email: "a.varga@example.com" });
  });

  it("leaves a credential after an unquoted comma out of the name", () => {
    expect(
      holdRecipientFromHeader("Aaron Varga, PhD <a@example.com>")
    ).toEqual({ name: "Aaron Varga", email: "a@example.com" });
  });

  it("names a quoted \"Last, First\" sender first name first", () => {
    expect(
      holdRecipientFromHeader('"Varga, Aaron" <a.varga@example.com>')
    ).toEqual({ name: "Aaron Varga", email: "a.varga@example.com" });
  });

  it("stops at the first address when more recipients follow", () => {
    expect(
      holdRecipientFromHeader(
        "Varga, Aaron <a.varga@example.com>, Jane Smith <jane@example.com>"
      )
    ).toEqual({ name: "Aaron Varga", email: "a.varga@example.com" });
  });

  it("takes the address itself, never a stray word before it", () => {
    expect(
      holdRecipientFromHeader("Varga, aaron.varga@example.com")
    ).toEqual({ name: "Aaron Varga", email: "aaron.varga@example.com" });
  });
});

describe("holdDraftWithSignature", () => {
  it("replaces the short Holds sender line with the full Email signature", () => {
    expect(
      holdDraftWithSignature(
        "Hi Jane,\n\nHere are three times.\n\nBest,\nAlex",
        "Alex Rivera\nExample Company\nalex@example.com"
      )
    ).toBe(
      "Hi Jane,\n\nHere are three times.\n\nBest,\nAlex Rivera\nExample Company\nalex@example.com"
    );
  });

  it("keeps the original API draft when no signature is configured", () => {
    expect(holdDraftWithSignature("Hi Jane,\n\nBest,\nAlex", "  ")).toBe(
      "Hi Jane,\n\nBest,\nAlex"
    );
  });

  it("appends a delimited signature when the draft has no standard sign-off", () => {
    expect(holdDraftWithSignature("Here are three times.", "Alex")).toBe(
      "Here are three times.\n\n-- \nAlex"
    );
  });
});
