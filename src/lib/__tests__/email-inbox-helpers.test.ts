import { describe, it, expect } from "vitest";
import {
  buildReplyAllRecipients,
  buildReplyRecipients,
  getInitials,
  deriveCompanyFromEmail,
  formatToLine,
  labelDotColor,
} from "@/lib/email-inbox-helpers";

describe("buildReplyRecipients", () => {
  it("answers the sender of a received message", () => {
    expect(
      buildReplyRecipients(
        {
          from: "Ingrid Tillman <ingrid@example.com>",
          to: "Arturo Natella <arturo@goamaru.com>, Jana <jana@example.com>",
        },
        "arturo@goamaru.com"
      )
    ).toEqual(["Ingrid Tillman <ingrid@example.com>"]);
  });

  it("keeps a sender whole when a bare comma sits in the name", () => {
    expect(
      buildReplyRecipients(
        { from: "Anthropic, PBC <billing@anthropic.com>", to: "arturo@goamaru.com" },
        "arturo@goamaru.com"
      )
    ).toEqual(["Anthropic, PBC <billing@anthropic.com>"]);
  });

  // Regression: a follow-up nobody had answered yet sat newest in the thread,
  // and Reply addressed the user back to themselves.
  it("answers everyone a sent message went to, without the user or its cc", () => {
    const followUp = {
      from: "Arturo Natella <arturo@goamaru.com>",
      to: "Ingrid Tillman <ingrid@example.com>, Arturo Natella <arturo@goamaru.com>, Jana <jana@example.com>",
      cc: "Isabella <isabella@example.com>",
    };

    expect(buildReplyRecipients(followUp, "ARTURO@GOAMARU.COM")).toEqual([
      "Ingrid Tillman <ingrid@example.com>",
      "Jana <jana@example.com>",
    ]);
  });

  it("answers the user when a sent message went to no one else", () => {
    // A note to self, and a Bcc-only send whose To is an empty group.
    for (const to of ["arturo@goamaru.com", "undisclosed-recipients:;", ""]) {
      expect(
        buildReplyRecipients({ from: "Arturo Natella <arturo@goamaru.com>", to }, "arturo@goamaru.com")
      ).toEqual(["Arturo Natella <arturo@goamaru.com>"]);
    }
  });

  it("answers the sender when the session has no address", () => {
    expect(
      buildReplyRecipients(
        { from: "Arturo Natella <arturo@goamaru.com>", to: "Ingrid Tillman <ingrid@example.com>" },
        ""
      )
    ).toEqual(["Arturo Natella <arturo@goamaru.com>"]);
  });
});

describe("buildReplyAllRecipients", () => {
  it("keeps every other participant while excluding the signed-in user", () => {
    expect(
      buildReplyAllRecipients(
        {
          from: "Ingrid Tillman <ingrid@example.com>",
          to: "Arturo Natella <arturo@goamaru.com>, Jana <jana@example.com>",
          cc: "Isabella <isabella@example.com>, Arturo Natella <arturo@goamaru.com>",
        },
        "arturo@goamaru.com"
      )
    ).toEqual({
      to: "Ingrid Tillman <ingrid@example.com>, Jana <jana@example.com>",
      cc: "Isabella <isabella@example.com>",
    });
  });

  it("targets the recipient rather than the sender for a sent message", () => {
    expect(
      buildReplyAllRecipients(
        {
          from: "Arturo Natella <arturo@goamaru.com>",
          to: "Ingrid Tillman <ingrid@example.com>",
        },
        "ARTURO@GOAMARU.COM"
      )
    ).toEqual({
      to: "Ingrid Tillman <ingrid@example.com>",
      cc: "",
    });
  });
});

describe("labelDotColor", () => {
  const PALETTE = ["#7EA6F0", "#4ADE80", "#E3B34E"];

  it("uses the user's own Gmail colour when they set one", () => {
    expect(labelDotColor("Label_1", "#ff0000")).toBe("#ff0000");
  });

  it("falls back to the design's label palette when Gmail has no colour", () => {
    expect(PALETTE).toContain(labelDotColor("Label_1"));
  });

  it("is stable for the same label across renders", () => {
    expect(labelDotColor("Label_42")).toBe(labelDotColor("Label_42"));
  });

  it("does not collapse every label onto one colour", () => {
    const ids = Array.from({ length: 30 }, (_, i) => `Label_${i}`);
    const used = new Set(ids.map((id) => labelDotColor(id)));
    expect(used.size).toBeGreaterThan(1);
  });

  it("never returns the reserved ember or HubSpot orange", () => {
    const ids = Array.from({ length: 50 }, (_, i) => `Label_${i}`);
    const used = new Set(ids.map((id) => labelDotColor(id)));
    expect(used.has("#E15B54")).toBe(false); // ember = the one warm accent
    expect(used.has("#F6A765")).toBe(false); // orange = reserved for HubSpot
  });
});

describe("getInitials", () => {
  it("takes first letters of two name parts", () => {
    expect(getInitials("Elena Fischer")).toBe("EF");
  });
  it("uses a single letter for one-word names", () => {
    expect(getInitials("Nina")).toBe("N");
  });
  it("falls back to the email local-part when no name", () => {
    expect(getInitials("daniel.osei@acme.io")).toBe("DO");
  });
  it("returns empty string for empty input", () => {
    expect(getInitials("")).toBe("");
  });
});

describe("deriveCompanyFromEmail", () => {
  it("capitalizes the second-level domain", () => {
    expect(deriveCompanyFromEmail("elena.fischer@northwind.co")).toBe("Northwind");
  });
  it("handles multi-part TLDs", () => {
    expect(deriveCompanyFromEmail("a@team.acme.co.uk")).toBe("Acme");
  });
  it("returns empty string when no domain", () => {
    expect(deriveCompanyFromEmail("notanemail")).toBe("");
  });
});

describe("formatToLine", () => {
  it("says 'to me' when the user is the only recipient", () => {
    expect(formatToLine("Arturo Natella <arturo@goamaru.com>", "arturo@goamaru.com")).toBe(
      "to me"
    );
  });
  it("shows the recipient name otherwise", () => {
    expect(formatToLine("Sarah K. <sarah@x.co>", "arturo@goamaru.com")).toBe("to Sarah K.");
  });
  // Regression: an introduction addressed to the user *and* a third party used
  // to render as a bare "to me", hiding the person being introduced.
  it("keeps co-recipients alongside the signed-in user", () => {
    expect(
      formatToLine(
        "ana.cardenas@boston.gov, Arturo Natella <arturo@goamaru.com>",
        "arturo@goamaru.com"
      )
    ).toBe("to ana.cardenas, me");
  });
  it("preserves header order when the user is listed first", () => {
    expect(
      formatToLine(
        "Arturo Natella <arturo@goamaru.com>, ana.cardenas@boston.gov",
        "arturo@goamaru.com"
      )
    ).toBe("to me, ana.cardenas");
  });
  it("lists every recipient by name when the session has no address", () => {
    expect(
      formatToLine("ana.cardenas@boston.gov, Arturo Natella <arturo@goamaru.com>", "")
    ).toBe("to ana.cardenas, Arturo Natella");
  });
});
