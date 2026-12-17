import { beforeEach, describe, expect, it, vi } from "vitest";

/* GET /api/briefing: signed-in users only, and `?fresh=1` is how Home asks for a briefing built after a change. */

const { buildBriefingData, requireAuth } = vi.hoisted(() => ({ buildBriefingData: vi.fn(), requireAuth: vi.fn() }));
vi.mock("@/lib/briefing", () => ({ buildBriefingData }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth }));

import { GET } from "../route";

const get = (query = "") => GET(new Request(`https://motion.example/api/briefing${query}`));

beforeEach(() => {
  buildBriefingData.mockReset().mockResolvedValue({ greeting: "Good morning", failed: [] });
  requireAuth.mockReset().mockResolvedValue(null);
});

describe("GET /api/briefing", () => {
  it("builds a fresh briefing when asked for one", async () => {
    const response = await get("?fresh=1");

    expect(buildBriefingData).toHaveBeenCalledTimes(1);
    expect(buildBriefingData).toHaveBeenCalledWith({ fresh: true });
    expect(await response.json()).toEqual({ greeting: "Good morning", failed: [] });
  });

  it("leaves the cached copy alone for a plain GET", async () => {
    await get();

    expect(buildBriefingData).toHaveBeenCalledTimes(1);
    expect(buildBriefingData).toHaveBeenCalledWith({ fresh: false });
  });

  // Only the one spelling Home sends skips the copy; anything else is a plain read.
  it.each(["?fresh=0", "?fresh=", "?fresh=true", "?other=1"])("treats %s as a plain GET", async (query) => {
    await get(query);

    expect(buildBriefingData).toHaveBeenCalledWith({ fresh: false });
  });

  it("builds nothing for someone who isn't signed in", async () => {
    requireAuth.mockResolvedValue(Response.json({ error: "Unauthorized" }, { status: 401 }));

    const response = await get("?fresh=1");

    expect(response.status).toBe(401);
    expect(buildBriefingData).not.toHaveBeenCalled();
  });
});
