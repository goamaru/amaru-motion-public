import { describe, expect, it } from "vitest";
import { getOnboardingReadiness } from "@/lib/onboarding-readiness";

const complete = {
  clientName: "Jane Client",
  clientEmail: "jane@example.com",
  scope: "Executive coaching and decision support.",
  fee: "$2,400 per month",
  invoiceLink: "https://invoice.example.com/jane",
  calendarLink: "https://calendar.example.com/arturo",
};

describe("getOnboardingReadiness", () => {
  it("keeps generated actions gated until their inputs are complete", () => {
    const readiness = getOnboardingReadiness({
      ...complete,
      clientEmail: "not-an-email",
      scope: "",
      invoiceLink: "",
    });

    expect(readiness.identityReady).toBe(false);
    expect(readiness.agreementReady).toBe(false);
    expect(readiness.emailReady).toBe(false);
    expect(readiness.missingAgreement).toContain("valid client email");
    expect(readiness.missingAgreement).toContain("scope of work");
    expect(readiness.missingEmail).toContain("invoice link");
  });

  it("allows agreement generation before email sending when links are still missing", () => {
    const readiness = getOnboardingReadiness({
      ...complete,
      invoiceLink: "",
      calendarLink: "",
    });

    expect(readiness.identityReady).toBe(true);
    expect(readiness.agreementReady).toBe(true);
    expect(readiness.emailReady).toBe(false);
  });

  it("reports a complete workflow only when every external-send input is present", () => {
    const readiness = getOnboardingReadiness(complete);
    expect(readiness.agreementReady).toBe(true);
    expect(readiness.emailReady).toBe(true);
    expect(readiness.missingEmail).toEqual([]);
  });
});
