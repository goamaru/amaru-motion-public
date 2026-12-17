import { describe, expect, it } from "vitest";
import {
  normalizeEmail,
  normalizeLinkedIn,
  normalizePhone,
  workDomain,
  normalizeName,
} from "../identity";

describe("CRM identity boundaries", () => {
  it("collapses Gmail aliases without changing work address dots or tags", () => {
    expect(normalizeEmail(" A.R.T+news@GoogleMail.com ")).toBe("art@gmail.com");
    expect(normalizeEmail(" A.R.T+news@Example.org ")).toBe(
      "a.r.t+news@example.org",
    );
  });
  it.each([
    "",
    "A <a@example.org>",
    "a@@example.org",
    "a@localhost",
    "a@-example.org",
    "a@ex ample.org",
  ])("rejects unsafe address %s", (value) => {
    expect(normalizeEmail(value)).toBeNull();
  });
  it("uses real public suffixes and excludes personal and internal domains", () => {
    expect(workDomain("sam@mail.brightlab.org")).toBe("brightlab.org");
    expect(workDomain("sam@research.example.co.uk")).toBe("example.co.uk");
    expect(workDomain("sam@proton.me")).toBeNull();
    expect(workDomain("sam@GOAMARU.com")).toBeNull();
    expect(workDomain("sam@tenant.github.io")).toBe("tenant.github.io");
  });
  it("normalizes US and international phones without dropping extensions", () => {
    expect(normalizePhone("(617) 555-0100")).toBe("+16175550100");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("6175550100 ext 4")).toBeNull();
    expect(normalizePhone("123")).toBeNull();
  });
  it("normalizes only LinkedIn profile URLs, not spoof hosts or companies", () => {
    expect(
      normalizeLinkedIn("https://uk.linkedin.com/in/Sam-Example/?trk=foo"),
    ).toBe("https://www.linkedin.com/in/sam-example");
    for (const value of [
      "https://linkedin.com.evil.org/in/sam",
      "https://evil@linkedin.com/in/sam",
      "https://linkedin.com/company/sam",
      "javascript://linkedin.com/in/sam",
    ]) {
      expect(normalizeLinkedIn(value)).toBeNull();
    }
    expect(normalizeName("  Sam   EXAMPLE ")).toBe("sam example");
  });
});
