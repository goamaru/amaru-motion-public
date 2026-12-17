/**
 * Pure helpers for HubSpot email associations — payload builders and response
 * parsers with no network calls, so they can be unit-tested directly (this
 * codebase mocks no HTTP). The network functions in `hubspot.ts` compose these.
 */

export type HubSpotObjectType = "contact" | "company" | "deal";

export interface HubSpotContactRef {
  id: string;
  name: string;
  email: string | null;
}

export interface HubSpotCompanyRef {
  id: string;
  name: string;
  domain: string | null;
}

export interface HubSpotDealRef {
  id: string;
  name: string;
  stage: string;
}

export interface HubSpotAssociationInput {
  objectType: HubSpotObjectType;
  objectId: string;
}

/** Verified against the live API (all HUBSPOT_DEFINED). */
export const ASSOCIATION_TYPE_IDS: Record<HubSpotObjectType, number> = {
  contact: 198,
  company: 186,
  deal: 210,
};

/** REST path segment for each object type. */
export const OBJECT_TYPE_PLURAL: Record<HubSpotObjectType, string> = {
  contact: "contacts",
  company: "companies",
  deal: "deals",
};

export function buildRecordSearchBody(
  query: string,
  opts: { searchProperty: string; properties: string[]; limit?: number }
): object {
  return {
    filterGroups: [
      { filters: [{ propertyName: opts.searchProperty, operator: "CONTAINS_TOKEN", value: query.trim() }] },
    ],
    properties: opts.properties,
    limit: opts.limit ?? 10,
  };
}

/**
 * HubSpot's free-text contact query searches its default contact properties,
 * including first name, last name, and email. This lets a single picker input
 * find "Danielle", "Ellery", or the full email address.
 */
export function buildContactSearchBody(query: string, limit = 10): object {
  return {
    query: query.trim(),
    properties: ["firstname", "lastname", "email"],
    limit,
  };
}

/**
 * Match a small set of email participants in one HubSpot search request.
 * Filter groups are OR-ed, so any exact email match is returned. Callers chunk
 * larger recipient lists to stay within HubSpot's filter-group limit.
 */
export function buildContactEmailMatchBody(emails: string[]): object {
  const normalized = Array.from(
    new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))
  );
  return {
    filterGroups: normalized.map((email) => ({
      filters: [{ propertyName: "email", operator: "EQ", value: email }],
    })),
    properties: ["firstname", "lastname", "email"],
    limit: Math.max(normalized.length, 1),
  };
}

interface RawSearchResult {
  id: string;
  properties?: Record<string, string | null | undefined>;
}

function resultsArray(json: unknown): RawSearchResult[] {
  if (!json || typeof json !== "object") return [];
  const results = (json as { results?: unknown }).results;
  return Array.isArray(results) ? (results as RawSearchResult[]) : [];
}

export function parseContactSearchResults(json: unknown): HubSpotContactRef[] {
  return resultsArray(json).map((r) => {
    const email = r.properties?.email?.trim() || null;
    const name = [r.properties?.firstname, r.properties?.lastname]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(" ");
    return {
      id: r.id,
      name: name || email || "Unnamed contact",
      email,
    };
  });
}

export function parseCompanySearchResults(json: unknown): HubSpotCompanyRef[] {
  return resultsArray(json).map((r) => ({
    id: r.id,
    name: r.properties?.name ?? "Unnamed company",
    domain: r.properties?.domain ?? null,
  }));
}

export function parseDealSearchResults(json: unknown): HubSpotDealRef[] {
  return resultsArray(json).map((r) => ({
    id: r.id,
    name: r.properties?.dealname ?? "Untitled deal",
    stage: r.properties?.dealstage ?? "",
  }));
}

export function buildCompanyCreateProperties(input: { name: string; domain?: string }): Record<string, string> {
  const properties: Record<string, string> = { name: input.name.trim() };
  const domain = input.domain?.trim();
  if (domain) properties.domain = domain;
  return properties;
}

export function buildAssociationSpec(
  objectType: HubSpotObjectType
): Array<{ associationCategory: "HUBSPOT_DEFINED"; associationTypeId: number }> {
  return [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: ASSOCIATION_TYPE_IDS[objectType] }];
}
