import { describe, expect, it } from "vitest";
import { completeRecipients } from "@/lib/email-addresses";

describe("completeRecipients", () => {
  it("leaves out a name still being typed", () => {
    expect(completeRecipients("Samir Farah <samir@example.test>, brian")).toBe(
      "Samir Farah <samir@example.test>",
    );
    expect(completeRecipients("brian")).toBe("");
  });

  it("leaves out an address still being typed", () => {
    expect(completeRecipients("ana@example.test, ben@exam")).toBe("ana@example.test");
    expect(completeRecipients("Ana Lopez <ana@example")).toBe("");
  });

  it("keeps complete addresses as written, quoted names with commas included", () => {
    expect(completeRecipients('"Farah, Samir" <samir@example.test>, ana@example.test')).toBe(
      '"Farah, Samir" <samir@example.test>, ana@example.test',
    );
  });

  it("is empty for an empty line", () => {
    expect(completeRecipients("  ")).toBe("");
  });
});
