import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({
  filteredPitches: vi.fn(),
  trackPitch: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/crm/store/pitches", async (importOriginal) => {
  const { requireActingUserId } = await import("@/lib/acting-user");
  // Each answer names the user it ran as, as the real store resolves them.
  const as = (fn: (...args: unknown[]) => unknown) =>
    async (...args: unknown[]) => ({
      owner: await requireActingUserId(),
      ...((await fn(...args)) as object),
    });
  return {
    ...(await importOriginal<typeof import("@/lib/crm/store/pitches")>()),
    filteredPitches: as(store.filteredPitches),
    trackPitch: as(store.trackPitch),
  };
});
import { GET, POST } from "@/app/api/crm/[[...path]]/route";

const owner = "00000000-0000-4000-8000-0000000000aa";
const conversation = "11111111-1111-4111-8111-111111111111";
const call = (method: "GET" | "POST", url: string, body?: unknown) => {
  const path = url.split("?")[0].split("/");
  return (method === "GET" ? GET : POST)(
    new Request(`https://motion.test/api/crm/${url}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ path }) },
  );
};
beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: owner } });
  store.filteredPitches.mockReset().mockResolvedValue({ items: [], total: 0 });
  store.trackPitch.mockReset().mockResolvedValue({ tracked: true });
});
describe("Settings' skipped sales pitches", () => {
  it("lists a page from the offset asked for, as the signed-in user", async () => {
    const response = await call("GET", "pitches?offset=20");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, items: [], total: 0 });
    expect(store.filteredPitches).toHaveBeenCalledWith(20);
  });
  it("starts at the first page", async () => {
    await call("GET", "pitches");
    expect(store.filteredPitches).toHaveBeenCalledWith(0);
  });
  it("refuses an offset that isn't a page", async () => {
    expect((await call("GET", "pitches?offset=-1")).status).toBe(400);
    expect(store.filteredPitches).not.toHaveBeenCalled();
  });
  it("tracks the conversation asked for, as the signed-in user", async () => {
    const response = await call("POST", "pitch-track", {
      conversation_id: conversation,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, tracked: true });
    expect(store.trackPitch).toHaveBeenCalledWith({
      conversation_id: conversation,
    });
  });
  it("refuses a conversation id that isn't one", async () => {
    const response = await call("POST", "pitch-track", {
      conversation_id: "not-an-id",
    });
    expect(response.status).toBe(400);
    expect(store.trackPitch).not.toHaveBeenCalled();
  });
  it("refuses both when signed out", async () => {
    auth.mockResolvedValue(null);
    expect((await call("GET", "pitches")).status).toBe(401);
    expect(
      (await call("POST", "pitch-track", { conversation_id: conversation }))
        .status,
    ).toBe(401);
    expect(store.filteredPitches).not.toHaveBeenCalled();
    expect(store.trackPitch).not.toHaveBeenCalled();
  });
});
