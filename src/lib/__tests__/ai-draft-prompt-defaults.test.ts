import { describe, expect, it } from "vitest";
import { aiDraftDialogCopy } from "@/lib/ai-draft-prompt-defaults";

describe("aiDraftDialogCopy", () => {
  // The dialog no longer pre-fills "Draft a warm, executive reply": with no input
  // the AI answered an invitation for Arturo ("coming solo"). It asks instead.
  it("asks for what to say, because the AI will not supply Arturo's answers", () => {
    for (const mode of ["reply", "forward", "new"] as const) {
      expect(aiDraftDialogCopy(mode, "brief").description).toMatch(/won't make up/i);
    }
  });

  it("keeps the brief copy specific to the compose mode", () => {
    expect(aiDraftDialogCopy("reply", "brief").title).toBe("Prompt reply draft");
    expect(aiDraftDialogCopy("forward", "brief").title).toBe("Prompt forwarding note");
    expect(aiDraftDialogCopy("new", "brief").title).toBe("Prompt email draft");
  });

  // Polish's guidance does not vary by compose mode — that is what keeps this a
  // 4-string problem instead of a 6-string one.
  it("uses one set of polish copy for every compose mode", () => {
    const modes = ["reply", "forward", "new"] as const;
    const descriptions = new Set(modes.map((m) => aiDraftDialogCopy(m, "polish").description));

    expect(descriptions.size).toBe(1);
    expect([...descriptions][0]).toMatch(/keep your meaning/i);
  });
});
