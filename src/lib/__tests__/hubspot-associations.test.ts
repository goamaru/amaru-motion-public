import { describe, it, expect } from "vitest";
import {
  ASSOCIATION_TYPE_IDS,
  OBJECT_TYPE_PLURAL,
  buildContactSearchBody,
  buildContactEmailMatchBody,
  buildRecordSearchBody,
  parseContactSearchResults,
  parseCompanySearchResults,
  parseDealSearchResults,
  buildCompanyCreateProperties,
  buildAssociationSpec,
} from "@/lib/hubspot-associations";

describe("ASSOCIATION_TYPE_IDS", () => {
  it("uses HubSpot's verified default type IDs", () => {
    expect(ASSOCIATION_TYPE_IDS).toEqual({ contact: 198, company: 186, deal: 210 });
  });
});

describe("OBJECT_TYPE_PLURAL", () => {
  it("maps each object type to its REST path segment", () => {
    expect(OBJECT_TYPE_PLURAL).toEqual({ contact: "contacts", company: "companies", deal: "deals" });
  });
});

describe("buildRecordSearchBody", () => {
  it("builds a CONTAINS_TOKEN search with a default limit of 10", () => {
    expect(
      buildRecordSearchBody("hallett", { searchProperty: "name", properties: ["name", "domain"] })
    ).toEqual({
      filterGroups: [{ filters: [{ propertyName: "name", operator: "CONTAINS_TOKEN", value: "hallett" }] }],
      properties: ["name", "domain"],
      limit: 10,
    });
  });

  it("trims the query and honors a custom limit", () => {
    const body = buildRecordSearchBody("  acme  ", {
      searchProperty: "dealname",
      properties: ["dealname", "dealstage"],
      limit: 5,
    }) as { filterGroups: { filters: { value: string }[] }[]; limit: number };
    expect(body.filterGroups[0].filters[0].value).toBe("acme");
    expect(body.limit).toBe(5);
  });
});

describe("buildContactSearchBody", () => {
  it("uses HubSpot's free-text contact query across returned name and email fields", () => {
    expect(buildContactSearchBody("  Ellery  ")).toEqual({
      query: "Ellery",
      properties: ["firstname", "lastname", "email"],
      limit: 10,
    });
  });
});

describe("buildContactEmailMatchBody", () => {
  it("builds exact OR filters for unique normalized participant emails", () => {
    expect(
      buildContactEmailMatchBody([
        " Melissa_Lopez@Crestmoor.edu ",
        "danielle_ellery@crestmoor.edu",
        "melissa_lopez@crestmoor.edu",
      ])
    ).toEqual({
      filterGroups: [
        {
          filters: [
            { propertyName: "email", operator: "EQ", value: "melissa_lopez@crestmoor.edu" },
          ],
        },
        {
          filters: [
            { propertyName: "email", operator: "EQ", value: "danielle_ellery@crestmoor.edu" },
          ],
        },
      ],
      properties: ["firstname", "lastname", "email"],
      limit: 2,
    });
  });
});

describe("parseContactSearchResults", () => {
  it("maps contact names and emails for the association picker", () => {
    expect(
      parseContactSearchResults({
        results: [
          {
            id: "3",
            properties: {
              firstname: "Danielle",
              lastname: "Ellery",
              email: "danielle_ellery@crestmoor.edu",
            },
          },
          { id: "4", properties: { email: "nameless@example.com" } },
        ],
      })
    ).toEqual([
      { id: "3", name: "Danielle Ellery", email: "danielle_ellery@crestmoor.edu" },
      { id: "4", name: "nameless@example.com", email: "nameless@example.com" },
    ]);
  });
});

describe("parseCompanySearchResults", () => {
  it("maps company results to refs", () => {
    expect(
      parseCompanySearchResults({
        results: [
          { id: "1", properties: { name: "Hallett & Pryor", domain: "hallettpryor.com" } },
          { id: "2", properties: { name: "Acme" } },
        ],
      })
    ).toEqual([
      { id: "1", name: "Hallett & Pryor", domain: "hallettpryor.com" },
      { id: "2", name: "Acme", domain: null },
    ]);
  });
  it("returns [] when results are missing", () => {
    expect(parseCompanySearchResults({})).toEqual([]);
    expect(parseCompanySearchResults(null)).toEqual([]);
  });
});

describe("parseDealSearchResults", () => {
  it("maps deal results to refs", () => {
    expect(
      parseDealSearchResults({ results: [{ id: "9", properties: { dealname: "Q3", dealstage: "s1" } }] })
    ).toEqual([{ id: "9", name: "Q3", stage: "s1" }]);
  });
  it("falls back to a placeholder name", () => {
    expect(parseDealSearchResults({ results: [{ id: "9", properties: {} }] })).toEqual([
      { id: "9", name: "Untitled deal", stage: "" },
    ]);
  });
});

describe("buildCompanyCreateProperties", () => {
  it("includes domain only when provided, trimming both", () => {
    expect(buildCompanyCreateProperties({ name: "  Acme ", domain: " acme.com " })).toEqual({
      name: "Acme",
      domain: "acme.com",
    });
    expect(buildCompanyCreateProperties({ name: "Acme" })).toEqual({ name: "Acme" });
  });
});

describe("buildAssociationSpec", () => {
  it("wraps the right type ID", () => {
    expect(buildAssociationSpec("company")).toEqual([
      { associationCategory: "HUBSPOT_DEFINED", associationTypeId: 186 },
    ]);
  });
});
