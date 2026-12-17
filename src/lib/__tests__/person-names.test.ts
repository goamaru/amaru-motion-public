import { describe, expect, it } from "vitest";
import { deriveRecipientFirstName, displayPersonName } from "@/lib/person-names";

describe("displayPersonName", () => {
  it.each([
    ["Ortega, Lena", "Lena Ortega"],
    ["Park, Daniel", "Daniel Park"],
    ["  Ortega ,  Lena  ", "Lena Ortega"],
    ["Lena Ortega", "Lena Ortega"],
    ["Lena Ortega, PhD", "Lena Ortega, PhD"],
    ["Valley EDC", "Valley EDC"],
    ["Ortega, Lena, MBA", "Ortega, Lena, MBA"],
    ["Ortega,", "Ortega"],
    ["", ""],
  ])("shows %j as %j", (raw, shown) => {
    expect(displayPersonName(raw)).toBe(shown);
  });

  // An organisation stored as a person is not "Last, First".
  it.each([
    ["Acme, Inc.", "Acme, Inc."],
    ["Northwind, LLC", "Northwind, LLC"],
    ["Crestmoor, Office of Career Services", "Crestmoor, Office of Career Services"],
  ])("leaves the organisation %j as written", (raw, shown) => {
    expect(displayPersonName(raw)).toBe(shown);
  });
});

describe("deriveRecipientFirstName", () => {
  it("takes the first name from a Last, First name", () => {
    expect(deriveRecipientFirstName("Ortega, Lena")).toBe("Lena");
  });

  it("refuses to guess a first name for an organization", () => {
    expect(deriveRecipientFirstName("Valley EDC")).toBeNull();
  });
});
