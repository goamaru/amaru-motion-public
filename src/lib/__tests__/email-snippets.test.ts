import { describe, expect, it } from "vitest";
import { cleanSnippet } from "@/lib/email-inbox-helpers";

describe("cleanSnippet", () => {
  it("decodes the HTML entities Gmail leaves in its snippet field", () => {
    expect(cleanSnippet("How&#39;s Thursday at 10:00 AM?")).toBe(
      "How's Thursday at 10:00 AM?"
    );
  });

  it("cuts the quoted tail after the reply's own content", () => {
    expect(
      cleanSnippet(
        "Would 12pm or 1pm work? On Thu, Aug 20, 2026 at 5:42 PM Arturo Natella &lt;arturo@goamaru.com&gt; wrote: How&#39;s Thursday?"
      )
    ).toBe("Would 12pm or 1pm work?");
  });

  it("cuts forwarded-message banners", () => {
    expect(
      cleanSnippet("Sharing this. ---------- Forwarded message --------- From: X")
    ).toBe("Sharing this.");
  });

  it("cuts Outlook From:/Sent: header runs", () => {
    expect(
      cleanSnippet("Perfect, thank you! From: Kristina Dunmore Sent: Thursday 5 PM")
    ).toBe("Perfect, thank you!");
  });

  it("keeps a snippet that IS only a quote rather than blanking it", () => {
    const onlyQuote = "On Thu, Aug 20 Kristina wrote: see you then";
    expect(cleanSnippet(onlyQuote)).toBe(onlyQuote);
  });

  it("does not cut prose that merely contains the word wrote", () => {
    expect(cleanSnippet("She wrote: the report is done")).toBe(
      "She wrote: the report is done"
    );
  });

  it("collapses whitespace and handles empty input", () => {
    expect(cleanSnippet("  a \n\n b  ")).toBe("a b");
    expect(cleanSnippet("")).toBe("");
  });
});
