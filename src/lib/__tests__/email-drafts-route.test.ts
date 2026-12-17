import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ auth: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: m.auth }));
vi.mock("@/lib/google-gmail", () => ({ listDrafts: m.list, createDraft: vi.fn(), getDraft: vi.fn() }));
import { GET } from "@/app/api/email/drafts/route";

const request = (query = "") => new NextRequest(`http://localhost/api/email/drafts${query}`);
const draft = { draftId: "d1", messageId: "m1", threadId: "t1", to: "Dana Whitfield <dana@example.test>", subject: "Spring pilot", snippet: "Thanks", date: "Wed, 21 Oct 2026 09:15:00 -0400" };

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue(null);
  m.list.mockResolvedValue([draft]);
});

describe("GET /api/email/drafts", () => {
  // Each draft listed costs Gmail a call, so Home asks for five and the route lets it.
  it("lists as many drafts as ?limit asks for", async () => {
    const response = await GET(request("?limit=5"));
    expect(m.list).toHaveBeenCalledWith(5);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([draft]);
  });

  it("keeps listing 25 when no limit is given", async () => {
    await GET(request());
    expect(m.list).toHaveBeenCalledWith(25);
  });

  it("never lists more than 25, or fewer than one", async () => {
    await GET(request("?limit=99"));
    await GET(request("?limit=0"));
    await GET(request("?limit=-4"));
    expect(m.list.mock.calls).toEqual([[25], [1], [1]]);
  });

  it.each(["", "abc", "NaN"])("falls back to 25 when the limit is %j", async (limit) => {
    await GET(request(`?limit=${limit}`));
    expect(m.list).toHaveBeenCalledWith(25);
  });

  it("requires authentication before reading the mailbox", async () => {
    m.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await GET(request("?limit=5"))).status).toBe(401);
    expect(m.list).not.toHaveBeenCalled();
  });

  it("answers a Gmail failure with its message and a 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.list.mockRejectedValue(new Error("Gmail is down"));
    const response = await GET(request("?limit=5"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Gmail is down" });
  });
});
