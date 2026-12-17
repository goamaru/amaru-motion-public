import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { requireAuth, searchContacts, searchCompanies, searchDeals } = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  searchContacts: vi.fn(),
  searchCompanies: vi.fn(),
  searchDeals: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/hubspot", () => ({ searchContacts, searchCompanies, searchDeals }));

import { GET } from "@/app/api/integrations/hubspot/search/route";

beforeEach(() => {
  requireAuth.mockReset();
  requireAuth.mockResolvedValue(null);
  searchContacts.mockReset();
  searchCompanies.mockReset();
  searchDeals.mockReset();
});

describe("HubSpot association search route", () => {
  it("routes contact searches by name or email to HubSpot contact search", async () => {
    const contacts = [
      {
        id: "contact-2",
        name: "Danielle Ellery",
        email: "danielle_ellery@crestmoor.edu",
      },
    ];
    searchContacts.mockResolvedValue(contacts);

    const response = await GET(
      new NextRequest(
        "http://localhost/api/integrations/hubspot/search?type=contact&q=Ellery"
      )
    );

    expect(response.status).toBe(200);
    expect(searchContacts).toHaveBeenCalledWith("Ellery");
    expect(await response.json()).toEqual({ results: contacts });
    expect(searchCompanies).not.toHaveBeenCalled();
    expect(searchDeals).not.toHaveBeenCalled();
  });

  it("rejects unknown association types", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost/api/integrations/hubspot/search?type=ticket&q=Ellery"
      )
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "type must be 'contact', 'company', or 'deal'",
    });
  });
});
