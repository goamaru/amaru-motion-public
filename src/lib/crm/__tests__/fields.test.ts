import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COMPANY_FIELDS,
  CURRENCIES,
  DEAL_FIELDS,
  DEAL_SECTION,
  DEAL_SURFACES,
  PERSON_FIELDS,
  PRICING,
  PRIORITY_LABELS,
  RELATIONSHIP_LABELS,
  checkSentence,
  defaultDealName,
  nameFromEmail,
  priorityLabel,
  refusedField,
  relationshipLabel,
  stageLabel,
} from "../fields";
import type { Stage } from "../types";

// A new owner's stages, as Settings starts them.
const stages: Stage[] = [
  { key: "exploring", label: "Exploring", kind: "open" },
  { key: "meeting", label: "Meeting", kind: "open" },
  { key: "proposal", label: "Proposal", kind: "open" },
  { key: "trial", label: "Trial", kind: "open" },
  { key: "customer", label: "Customer", kind: "won" },
  { key: "parked", label: "Parked", kind: "parked" },
  { key: "not_a_fit", label: "Not a fit", kind: "lost" },
];
const keys = <Key extends string>(list: ReadonlyArray<{ key: Key }>) =>
  list.map((s) => s.key);

describe("the CRM's field list", () => {
  it("names a new deal after its company, else its first person, else leaves it empty", () => {
    expect(defaultDealName({ name: "Acme" }, [{ name: "Bo Chen" }])).toBe(
      "Acme",
    );
    expect(
      defaultDealName(null, [{ name: "Bo Chen" }, { name: "Jane Doe" }]),
    ).toBe("Bo Chen");
    expect(defaultDealName(null, [])).toBe("");
  });
  it("says a stage by its name, and by its code once Settings no longer has it", () => {
    expect(stageLabel(stages, "not_a_fit")).toBe("Not a fit");
    expect(stageLabel(stages, "pilot")).toBe("pilot");
  });
  it("takes someone's name from an email's address line, else the part of the address before @", () => {
    expect(nameFromEmail('"Jane Doe" <jane@x.org>', "jane@x.org")).toBe(
      "Jane Doe",
    );
    expect(nameFromEmail("", "jdoe@x.org")).toBe("jdoe");
    expect(nameFromEmail("Jane Doe <jane@x.org>", "jane@x.org")).toBe(
      "Jane Doe",
    );
    // A line that is only the address gives no name.
    expect(nameFromEmail("jane@x.org", "jane@x.org")).toBe("jane");
    expect(nameFromEmail(" <jane@x.org> ", "jane@x.org")).toBe("jane");
  });
  it("lists a deal's boxes once, in the order every form shows them", () => {
    expect(DEAL_FIELDS.map((f) => f.label)).toEqual([
      "Company (optional)",
      "People",
      "How it's priced",
      "Deal name",
      "Stage",
      "Value",
      "Currency",
      "Next step",
      "Notes",
    ]);
    // The section every deal form shares follows Company and People.
    expect(DEAL_SECTION).toEqual(keys(DEAL_FIELDS).slice(2));
    expect(PERSON_FIELDS.map((f) => f.label)).toEqual([
      "Name",
      "Title",
      "Company",
      "Email",
      "LinkedIn profile",
      "Phone",
      "Relationship",
      "Category",
      "Priority",
      "Notes",
    ]);
    expect(COMPANY_FIELDS.map((f) => f.label)).toEqual([
      "Name",
      "Website",
      "What they do",
      "Category",
      "Priority",
      "Notes",
    ]);
  });
  it("says what's wrong with any box in words that follow its name", () => {
    for (const field of [...DEAL_FIELDS, ...PERSON_FIELDS, ...COMPANY_FIELDS])
      expect(field.problem, field.key).toMatch(/^[a-z].*[^.]$/);
    const currency = DEAL_FIELDS.find((f) => f.key === "currency")!;
    expect(`Check ${currency.label}: ${currency.problem}.`).toBe(
      "Check Currency: use three letters, like USD.",
    );
  });
  it("says what to fix in a box, Company without its '(optional)'", () => {
    const deal = (key: string) => DEAL_FIELDS.find((f) => f.key === key)!;
    expect(checkSentence(deal("currency"))).toBe(
      "Check Currency: use three letters, like USD.",
    );
    expect(checkSentence(deal("company_id"))).toBe(
      "Check Company: pick a company from the list, or leave it empty.",
    );
    expect(checkSentence(PERSON_FIELDS[0])).toBe(
      "Check Name: type a name, up to 300 characters.",
    );
  });
  it("finds the first box a refusal names, by where it was in what was sent", () => {
    // Zod's paths: a box at the top, an item of a list under its box.
    expect(
      refusedField(DEAL_FIELDS, [["value"], ["person_ids", 3], ["currency"]])
        ?.key,
    ).toBe("person_ids");
    // In the form's order, not the order the refusals came in.
    expect(refusedField(DEAL_FIELDS, [["notes"], ["next_step"]])?.key).toBe(
      "next_step",
    );
    expect(refusedField(COMPANY_FIELDS, [[], ["website"]])?.key).toBe(
      "website",
    );
    // What no form shows names no box.
    expect(refusedField(PERSON_FIELDS, [["identities", 0, "kind"]])).toBe(
      undefined,
    );
    expect(refusedField(DEAL_FIELDS, [])).toBe(undefined);
  });
  it("reads a priority or a relationship in words, and anything else as it is", () => {
    expect(priorityLabel("top10")).toBe("Top 10");
    expect(priorityLabel("high")).toBe("High");
    expect(relationshipLabel("prospect")).toBe("Prospect");
    expect(priorityLabel("urgent")).toBe("urgent");
    expect(relationshipLabel("constructor")).toBe("constructor");
  });
  it("says which deal boxes each form shows, in the list's order, and why it leaves one out", () => {
    for (const [name, surface] of Object.entries(DEAL_SURFACES)) {
      expect(surface.fields, name).toEqual(
        keys(DEAL_FIELDS).filter((key) => surface.fields.includes(key)),
      );
      // Each box is shown or has a reason.
      expect(
        keys(DEAL_FIELDS).filter(
          (key) => !surface.fields.includes(key) && !surface.leftOut[key],
        ),
        name,
      ).toEqual([]);
    }
    expect(DEAL_SURFACES.add.fields).toEqual(keys(DEAL_FIELDS));
    expect(DEAL_SURFACES.card.fields).toEqual(keys(DEAL_FIELDS));
    // People stay on the deal's page; Edit moves the stage anywhere.
    expect(Object.keys(DEAL_SURFACES.edit.leftOut)).toEqual(["person_ids"]);
    expect(DEAL_SURFACES.edit.stages).toBe("any");
    expect(DEAL_SURFACES.add.stages).toBe("start");
    expect(DEAL_SURFACES.card.stages).toBe("start");
  });
  it("reads every choice in words", () => {
    expect(Object.values(PRIORITY_LABELS)).toEqual([
      "Top 10",
      "High",
      "Medium",
      "Explore",
    ]);
    expect(RELATIONSHIP_LABELS).toEqual({
      prospect: "Prospect",
      customer: "Customer",
      partner: "Partner",
      funder: "Funder",
      vendor: "Vendor",
      personal: "Personal",
      other: "Other",
    });
    expect(CURRENCIES).toEqual(["USD", "EUR", "GBP", "CAD"]);
    expect(PRICING).toEqual([
      { value: "fixed", label: "One amount" },
      { value: "ongoing", label: "Ongoing, billed as you go" },
    ]);
  });
  it("imports only types, so the browser never loads zod or the server's code", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../fields.ts", import.meta.url)),
      "utf8",
    );
    const imports = source.match(/^import\b.*$/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((line) => !line.startsWith("import type "))).toEqual(
      [],
    );
  });
});
