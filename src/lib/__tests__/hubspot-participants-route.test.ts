import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { requireAuth, findContactsByEmails } = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  findContactsByEmails: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/hubspot", () => ({ findContactsByEmails }));

import { POST } from "@/app/api/integrations/hubspot/participants/route";

beforeEach(() => {
  requireAuth.mockReset();
  requireAuth.mockResolvedValue(null);
  findContactsByEmails.mockReset();
});

describe("HubSpot email participant route", () => {
  it("normalizes and matches all submitted participant emails", async () => {
    const contacts = [
      {
        id: "contact-danielle",
        name: "Danielle Ellery",
        email: "danielle_ellery@crestmoor.edu",
      },
    ];
    findContactsByEmails.mockResolvedValue(contacts);

    const response = await POST(
      new NextRequest("http://localhost/api/integrations/hubspot/participants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          emails: [
            " Melissa_Lopez@Crestmoor.edu ",
            "danielle_ellery@crestmoor.edu",
            "melissa_lopez@crestmoor.edu",
          ],
        }),
      })
    );

    expect(response.status).toBe(200);
    expect(findContactsByEmails).toHaveBeenCalledWith([
      "melissa_lopez@crestmoor.edu",
      "danielle_ellery@crestmoor.edu",
    ]);
    expect(await response.json()).toEqual({ contacts });
  });

  it("rejects a non-array payload", async () => {
    const response = await POST(
      new NextRequest("http://localhost/api/integrations/hubspot/participants", {
        method: "POST",
        body: JSON.stringify({ emails: "danielle_ellery@crestmoor.edu" }),
      })
    );

    expect(response.status).toBe(400);
    expect(findContactsByEmails).not.toHaveBeenCalled();
  });
});
