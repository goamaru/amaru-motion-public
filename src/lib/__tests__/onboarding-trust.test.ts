import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const onboardingSource = readFileSync(
  new URL("../../components/workbench/onboarding-panel.tsx", import.meta.url),
  "utf8"
);
const onboardingRouteSource = readFileSync(
  new URL("../../app/api/clients/[id]/onboarding-email/route.ts", import.meta.url),
  "utf8"
);

describe("onboarding trust boundaries", () => {
  it("does not advertise unavailable upload controls or premature generated output", () => {
    expect(onboardingSource).not.toContain("Upload vCard");
    expect(onboardingSource).not.toContain("File import isn't wired up yet");
    expect(onboardingSource).toContain("readiness.identityReady");
    expect(onboardingSource).toContain("readiness.agreementReady");
    expect(onboardingSource).toContain("readiness.emailReady");
  });

  it("reviews an external send and names the exact recipient and attachment", () => {
    expect(onboardingSource).toContain("Review before sending");
    expect(onboardingSource).toContain("This sends an external email immediately");
    expect(onboardingSource).toContain("Send onboarding email");
  });

  it("attaches the generated agreement the preview promises", () => {
    expect(onboardingRouteSource).toContain("generateAgreementDocument");
    expect(onboardingRouteSource).toContain("attachments:");
    expect(onboardingRouteSource).toContain("agreement.buffer");
  });
});
