import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/crm/store/today", async (importOriginal) => {
  const { requireActingUserId } = await import("@/lib/acting-user");
  return {
    ...(await importOriginal<typeof import("@/lib/crm/store/today")>()),
    // Each store transaction resolves the owner, as the real stores do.
    todayOverview: async () => ({
      owners: [
        await requireActingUserId(),
        await requireActingUserId(),
        await requireActingUserId(),
      ],
    }),
    todayCounts: async () => ({
      your_move: 2,
      follow_up: 1,
      coming_up: 4,
      needs_review: 0,
      not_contacted: 3,
    }),
  };
});
import { GET } from "@/app/api/crm/[[...path]]/route";
const owner = "00000000-0000-4000-8000-0000000000aa";
const overview = () =>
  GET(new Request("https://motion.test/api/crm/today?view=overview"), {
    params: Promise.resolve({ path: ["today"] }),
  });
beforeEach(() => mocks.auth.mockReset());
describe("CRM route sign-in", () => {
  it("looks the session up once per request", async () => {
    mocks.auth.mockResolvedValue({ user: { id: owner } });
    const response = await overview();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owners: [owner, owner, owner] });
    // Each lookup queries the sessions table on the same small pool.
    expect(mocks.auth).toHaveBeenCalledTimes(1);
  });
  it("still refuses a signed-out request", async () => {
    mocks.auth.mockResolvedValue(null);
    expect((await overview()).status).toBe(401);
  });
});
describe("Today counts for the workspace menu", () => {
  it("answers with the counts alone", async () => {
    mocks.auth.mockResolvedValue({ user: { id: owner } });
    const response = await GET(
      new Request("https://motion.test/api/crm/today?view=counts"),
      { params: Promise.resolve({ path: ["today"] }) },
    );
    expect(await response.json()).toEqual({
      counts: {
        your_move: 2,
        follow_up: 1,
        coming_up: 4,
        needs_review: 0,
        not_contacted: 3,
      },
    });
  });
});
