import { describe, expect, it } from "vitest";
import {
  companyPatch,
  dealCreate,
  dealPatch,
  personPatch,
  pipelineNewDeal,
} from "../store/records";
import {
  COMPANY_FIELDS,
  DEAL_SECTION,
  DEAL_SURFACES,
  PERSON_FIELDS,
} from "../fields";

/* The server's schemas take the boxes the field list names, so a box added
   to a form, or a key added to a schema, can't go missing from the other. */

const keys = (schema: { shape: object }) => Object.keys(schema.shape).sort();
const sorted = (list: ReadonlyArray<string>) => [...list].sort();
type Schema = {
  parse: (input: unknown) => { currency?: string };
  safeParse: (input: unknown) => { success: boolean };
};

describe("the deal schemas and the field list", () => {
  it("the email card's new deal takes Add deal's boxes but its company and people", () => {
    expect(keys(pipelineNewDeal)).toEqual(
      keys(dealCreate).filter(
        (key) => key !== "company_id" && key !== "person_ids",
      ),
    );
  });
  it("takes a currency typed in small letters or with spaces as three capitals", () => {
    const schemas: Array<[string, Schema, object]> = [
      ["dealPatch", dealPatch, {}],
      ["dealCreate", dealCreate, { name: "Acme pilot" }],
      ["pipelineNewDeal", pipelineNewDeal, { name: "Acme pilot" }],
    ];
    for (const [name, schema, rest] of schemas) {
      expect(schema.parse({ ...rest, currency: " usd " }).currency, name).toBe(
        "USD",
      );
      for (const typed of ["US", "$", "usdx", "u s d"])
        expect(
          schema.safeParse({ ...rest, currency: typed }).success,
          `${name}: ${typed}`,
        ).toBe(false);
    }
  });
  it("refuses Next step date and Target close date, which no form shows now, as fields it doesn't know", () => {
    const schemas: Array<[string, Schema, object]> = [
      ["dealPatch", dealPatch, {}],
      ["dealCreate", dealCreate, { name: "Acme pilot" }],
      ["pipelineNewDeal", pipelineNewDeal, { name: "Acme pilot" }],
    ];
    for (const [name, schema, rest] of schemas)
      for (const key of ["close_on", "next_step_on"]) {
        const sent = { ...rest, [key]: "2026-11-30" };
        expect(schema.safeParse(sent), `${name}: ${key}`).toMatchObject({
          success: false,
          error: {
            issues: [{ code: "unrecognized_keys", keys: [key], path: [] }],
          },
        });
      }
  });
  it("names the deal boxes each form shows, and no others", () => {
    expect(keys(dealCreate)).toEqual(sorted(DEAL_SURFACES.add.fields));
    expect(keys(dealPatch)).toEqual(sorted(DEAL_SURFACES.edit.fields));
    expect(keys(pipelineNewDeal)).toEqual(sorted(DEAL_SECTION));
  });
  it("names every person and company box", () => {
    // Show and Hide are on a person's page. Email, LinkedIn profile and Phone
    // are the identities Add person sends.
    expect(
      sorted([
        ...keys(personPatch).filter((key) => key !== "hidden"),
        "email",
        "linkedin",
        "phone",
      ]),
    ).toEqual(sorted(PERSON_FIELDS.map((f) => f.key)));
    expect(keys(companyPatch)).toEqual(
      sorted(COMPANY_FIELDS.map((f) => f.key)),
    );
  });
  it("takes a stage for a new deal from every place one is made, and for an edit", () => {
    expect(dealCreate.parse({ name: "Acme pilot", stage: "meeting" })).toEqual({
      name: "Acme pilot",
      stage: "meeting",
    });
    expect(
      pipelineNewDeal.parse({ name: "Acme pilot", stage: "meeting" }),
    ).toEqual({ name: "Acme pilot", stage: "meeting" });
    expect(dealPatch.parse({ stage: "proposal" })).toEqual({
      stage: "proposal",
    });
    // The card's company and people come from the rest of its form.
    expect(
      pipelineNewDeal.safeParse({ name: "Acme pilot", company_id: null })
        .success,
    ).toBe(false);
  });
});
