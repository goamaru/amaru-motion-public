import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({
  neverTrackChoices: vi.fn(),
  neverTrackConversation: vi.fn(),
  undoNeverTrack: vi.fn(),
  setNeverTrack: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/crm/store/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crm/store/settings")>()),
  ...store,
}));
import { GET, POST } from "@/app/api/crm/[[...path]]/route";

const owner = "00000000-0000-4000-8000-0000000000aa";
const conversation = "11111111-1111-4111-8111-111111111111";
const undo = "22222222-2222-4222-8222-222222222222";
const call = (
  method: "GET" | "POST",
  path: string[],
  body?: unknown,
) =>
  (method === "GET" ? GET : POST)(
    new Request(`https://motion.test/api/crm/${path.join("/")}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ path }) },
  );
beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: owner } });
  for (const fn of Object.values(store)) fn.mockReset().mockResolvedValue({ ok: true });
});
describe("Spam on a Today card", () => {
  it("asks who on the conversation can be stopped", async () => {
    store.neverTrackChoices.mockResolvedValue({ people: [], domains: [] });
    const response = await call("GET", ["never-track", "conversation", conversation]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ people: [], domains: [] });
    expect(store.neverTrackChoices).toHaveBeenCalledWith(conversation);
  });
  it("never tracks who was ticked", async () => {
    const ticked = { id: conversation, people: [owner], domains: ["leadflow.io"] };
    const response = await call("POST", ["never-track", "conversation"], ticked);
    expect(response.status).toBe(200);
    expect(store.neverTrackConversation).toHaveBeenCalledWith(ticked);
    expect(store.setNeverTrack).not.toHaveBeenCalled();
  });
  it("passes the block along with who was ticked", async () => {
    const ticked = { id: conversation, people: [owner], domains: [], block: true };
    const response = await call("POST", ["never-track", "conversation"], ticked);
    expect(response.status).toBe(200);
    expect(store.neverTrackConversation).toHaveBeenCalledWith(ticked);
  });
  it("undoes it", async () => {
    const response = await call("POST", ["never-track", undo, "undo"], {});
    expect(response.status).toBe(200);
    expect(store.undoNeverTrack).toHaveBeenCalledWith(undo);
    expect(store.setNeverTrack).not.toHaveBeenCalled();
  });
  it("leaves Settings' Never track list as it was", async () => {
    const entry = { kind: "domain", value: "leadflow.io" };
    await call("POST", ["never-track"], entry);
    expect(store.setNeverTrack).toHaveBeenCalledWith(entry);
    expect(store.neverTrackConversation).not.toHaveBeenCalled();
  });
});
