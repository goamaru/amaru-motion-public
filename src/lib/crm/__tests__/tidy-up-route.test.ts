import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({
  tidyUp: vi.fn(),
  applyTidyUp: vi.fn(),
  undoTidyUp: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/crm/store/tidy-up", () => store);
import { GET, POST } from "@/app/api/crm/[[...path]]/route";

const owner = "00000000-0000-4000-8000-0000000000aa";
const undo = "22222222-2222-4222-8222-222222222222";
const call = (method: "GET" | "POST", path: string[], body?: unknown) =>
  (method === "GET" ? GET : POST)(
    new Request(`https://motion.test/api/crm/${path.join("/")}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ path }) },
  );
beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: owner } });
  for (const fn of Object.values(store))
    fn.mockReset().mockResolvedValue({ ok: true });
});
describe("Settings → Tidy up", () => {
  it("lists what's left to tidy", async () => {
    const list = {
      boxes: { people: [], companies: [], deals: [] },
      names: [],
      companies: [],
      checking: 2,
    };
    store.tidyUp.mockResolvedValue(list);
    const response = await call("GET", ["tidy-up"]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(list);
  });
  it("applies what's ticked", async () => {
    const ticked = { boxes: [], names: [], companies: [] };
    const response = await call("POST", ["tidy-up"], ticked);
    expect(response.status).toBe(200);
    expect(store.applyTidyUp).toHaveBeenCalledWith(ticked);
    expect(store.undoTidyUp).not.toHaveBeenCalled();
  });
  it("undoes it", async () => {
    const response = await call("POST", ["tidy-up", undo, "undo"], {});
    expect(response.status).toBe(200);
    expect(store.undoTidyUp).toHaveBeenCalledWith(undo);
    expect(store.applyTidyUp).not.toHaveBeenCalled();
  });
  it("still refuses a signed-out request", async () => {
    auth.mockResolvedValue(null);
    expect((await call("GET", ["tidy-up"])).status).toBe(401);
    expect((await call("POST", ["tidy-up"], {})).status).toBe(401);
    expect(store.tidyUp).not.toHaveBeenCalled();
    expect(store.applyTidyUp).not.toHaveBeenCalled();
  });
});
