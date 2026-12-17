import { describe, it, expect } from "vitest";
import {
  ENGAGEMENT_TYPES,
  getEngagementCopy,
  firstNameOf,
  buildContractFilename,
  buildOnboardingEmailCopy,
  buildOnboardingEmailPlainText,
  ONBOARDING_EMAIL_SUBJECT,
  type EngagementType,
} from "@/lib/engagement-copy";

describe("ENGAGEMENT_TYPES", () => {
  it("lists exactly the four design types, in pill order", () => {
    expect(ENGAGEMENT_TYPES).toEqual(["coaching", "advisory", "workshop", "project"]);
  });
});

describe("getEngagementCopy", () => {
  it("maps coaching exactly per the design spec", () => {
    expect(getEngagementCopy("coaching")).toEqual({
      type: "coaching",
      pillLabel: "Coaching",
      engagementLabel: "coaching engagement",
      agreementName: "coaching agreement",
      sessionWord: "first session",
      scheduleLabel: "Schedule Our First Session",
      docName: "Coaching Agreement",
    });
  });

  it("maps advisory exactly per the design spec", () => {
    expect(getEngagementCopy("advisory")).toEqual({
      type: "advisory",
      pillLabel: "Advisory",
      engagementLabel: "advisory engagement",
      agreementName: "advisory agreement",
      sessionWord: "kickoff",
      scheduleLabel: "Schedule Our Kickoff",
      docName: "Advisory Services Agreement",
    });
  });

  it("maps workshop exactly per the design spec (label has no 'engagement' suffix)", () => {
    expect(getEngagementCopy("workshop")).toEqual({
      type: "workshop",
      pillLabel: "Workshop",
      engagementLabel: "workshop",
      agreementName: "workshop agreement",
      sessionWord: "first session",
      scheduleLabel: "Schedule the First Session",
      docName: "Workshop Agreement",
    });
  });

  it("maps project exactly per the design spec (label has no 'engagement' suffix)", () => {
    expect(getEngagementCopy("project")).toEqual({
      type: "project",
      pillLabel: "Project",
      engagementLabel: "project",
      agreementName: "statement of work",
      sessionWord: "kickoff",
      scheduleLabel: "Schedule Our Kickoff",
      docName: "Statement of Work",
    });
  });
});

describe("firstNameOf", () => {
  it("takes the first whitespace-separated token", () => {
    expect(firstNameOf("Greg Whitman")).toBe("Greg");
  });

  it("handles a single-word name", () => {
    expect(firstNameOf("Cher")).toBe("Cher");
  });

  it("falls back to 'there' for an empty/blank name", () => {
    expect(firstNameOf("")).toBe("there");
    expect(firstNameOf("   ")).toBe("there");
  });

  it("trims leading whitespace before splitting", () => {
    expect(firstNameOf("  Greg Whitman")).toBe("Greg");
  });
});

describe("buildContractFilename", () => {
  it("builds '{doc name} — {client}.doc' for each engagement type", () => {
    expect(buildContractFilename("coaching", "Greg Whitman")).toBe("Coaching Agreement — Greg Whitman.doc");
    expect(buildContractFilename("advisory", "Greg Whitman")).toBe("Advisory Services Agreement — Greg Whitman.doc");
    expect(buildContractFilename("workshop", "Greg Whitman")).toBe("Workshop Agreement — Greg Whitman.doc");
    expect(buildContractFilename("project", "Greg Whitman")).toBe("Statement of Work — Greg Whitman.doc");
  });

  it("falls back to 'Client' when the name is blank", () => {
    expect(buildContractFilename("coaching", "")).toBe("Coaching Agreement — Client.doc");
    expect(buildContractFilename("coaching", "   ")).toBe("Coaching Agreement — Client.doc");
  });

  it("trims a padded client name", () => {
    expect(buildContractFilename("coaching", "  Greg Whitman  ")).toBe("Coaching Agreement — Greg Whitman.doc");
  });
});

describe("ONBOARDING_EMAIL_SUBJECT", () => {
  it("is the exact design copy, fixed regardless of engagement type", () => {
    expect(ONBOARDING_EMAIL_SUBJECT).toBe("Welcome aboard — a few quick steps to get started");
  });
});

const BASE_FIELDS = {
  clientName: "Greg Whitman",
  engagementType: "coaching" as EngagementType,
  invoiceLink: "https://link.waveapps.com/yzyjqw-s37vub",
  calendarLink: "https://app.usemotion.com/meet/arturo-natella/ypchdxv",
};

describe("buildOnboardingEmailCopy", () => {
  it("renders the coaching engagement's live copy exactly", () => {
    const copy = buildOnboardingEmailCopy(BASE_FIELDS);
    expect(copy.subject).toBe(ONBOARDING_EMAIL_SUBJECT);
    expect(copy.greeting).toBe("Hey Greg,");
    expect(copy.intro).toBe("I'm excited to partner with you and get this work underway.");
    expect(copy.leadIn).toBe(
      "To make our coaching engagement official and get our first session on the calendar, here are the three simple steps:"
    );
    expect(copy.steps).toHaveLength(3);
    expect(copy.steps[0]).toEqual({ n: 1, title: "Review & Sign.", body: "The coaching agreement is attached." });
    expect(copy.steps[1]).toEqual({
      n: 2,
      title: "Submit Payment.",
      body: "You can pay via the invoice here:",
      linkLabel: BASE_FIELDS.invoiceLink,
      linkHref: BASE_FIELDS.invoiceLink,
    });
    expect(copy.steps[2]).toEqual({
      n: 3,
      title: "Schedule Our First Session.",
      body: "Use my calendar link to find a time that works:",
      linkLabel: BASE_FIELDS.calendarLink,
      linkHref: BASE_FIELDS.calendarLink,
    });
    expect(copy.closing).toBe("Once those are taken care of, we can hit the ground running. Looking forward to it!");
    expect(copy.signoff).toBe("Best, Arturo");
  });

  it("rewrites the lead-in and step copy live for advisory", () => {
    const copy = buildOnboardingEmailCopy({ ...BASE_FIELDS, engagementType: "advisory" });
    expect(copy.leadIn).toBe(
      "To make our advisory engagement official and get our kickoff on the calendar, here are the three simple steps:"
    );
    expect(copy.steps[0].body).toBe("The advisory agreement is attached.");
    expect(copy.steps[2].title).toBe("Schedule Our Kickoff.");
  });

  it("drops the 'engagement' suffix for workshop, per the design's literal label", () => {
    const copy = buildOnboardingEmailCopy({ ...BASE_FIELDS, engagementType: "workshop" });
    expect(copy.leadIn).toBe(
      "To make our workshop official and get our first session on the calendar, here are the three simple steps:"
    );
    expect(copy.steps[0].body).toBe("The workshop agreement is attached.");
    expect(copy.steps[2].title).toBe("Schedule the First Session.");
  });

  it("uses 'statement of work' and drops the 'engagement' suffix for project", () => {
    const copy = buildOnboardingEmailCopy({ ...BASE_FIELDS, engagementType: "project" });
    expect(copy.leadIn).toBe(
      "To make our project official and get our kickoff on the calendar, here are the three simple steps:"
    );
    expect(copy.steps[0].body).toBe("The statement of work is attached.");
    expect(copy.steps[2].title).toBe("Schedule Our Kickoff.");
  });

  it("falls back the greeting name to 'there' when the client name is blank", () => {
    const copy = buildOnboardingEmailCopy({ ...BASE_FIELDS, clientName: "" });
    expect(copy.greeting).toBe("Hey there,");
  });

  it("passes through blank invoice/calendar links as empty strings rather than fabricating placeholders", () => {
    const copy = buildOnboardingEmailCopy({ ...BASE_FIELDS, invoiceLink: "", calendarLink: "" });
    expect(copy.steps[1].linkHref).toBe("");
    expect(copy.steps[2].linkHref).toBe("");
  });
});

describe("buildOnboardingEmailPlainText", () => {
  it("joins the coaching copy into the exact plain-text body used for Copy/Send", () => {
    const text = buildOnboardingEmailPlainText(BASE_FIELDS);
    expect(text).toBe(
      [
        "Hey Greg,",
        "",
        "I'm excited to partner with you and get this work underway.",
        "",
        "To make our coaching engagement official and get our first session on the calendar, here are the three simple steps:",
        "",
        "1. Review & Sign. The coaching agreement is attached.",
        "",
        `2. Submit Payment. You can pay via the invoice here: ${BASE_FIELDS.invoiceLink}`,
        "",
        `3. Schedule Our First Session. Use my calendar link to find a time that works: ${BASE_FIELDS.calendarLink}`,
        "",
        "Once those are taken care of, we can hit the ground running. Looking forward to it!",
        "",
        "Best, Arturo",
      ].join("\n")
    );
  });

  it("has no trailing space on a step line when its link is blank", () => {
    const text = buildOnboardingEmailPlainText({ ...BASE_FIELDS, invoiceLink: "" });
    const line = text.split("\n").find((l) => l.startsWith("2. Submit Payment."));
    expect(line).toBe("2. Submit Payment. You can pay via the invoice here:");
  });

  it("rewrites every line for a non-coaching type (project)", () => {
    const text = buildOnboardingEmailPlainText({ ...BASE_FIELDS, engagementType: "project" });
    expect(text).toContain(
      "To make our project official and get our kickoff on the calendar, here are the three simple steps:"
    );
    expect(text).toContain("1. Review & Sign. The statement of work is attached.");
    expect(text).toContain(`3. Schedule Our Kickoff. Use my calendar link to find a time that works: ${BASE_FIELDS.calendarLink}`);
  });
});
