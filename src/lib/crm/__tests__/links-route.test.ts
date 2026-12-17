import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const fns = vi.hoisted(() => ({
  mapData: vi.fn(),
  addLink: vi.fn(),
  editLink: vi.fn(),
  removeLinks: vi.fn(),
  undoRemoveLinks: vi.fn(),
}));
const reading = vi.hoisted(() => ({
  introSample: vi.fn(),
  startIntroReading: vi.fn(),
  stopIntroReading: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/crm/store/intro-reads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crm/store/intro-reads")>()),
  ...reading,
}));
vi.mock("@/lib/crm/store/links", () => ({
  mapData: fns.mapData,
  addLink: fns.addLink,
  editLink: fns.editLink,
  removeLinks: fns.removeLinks,
  undoRemoveLinks: fns.undoRemoveLinks,
}));
// What gets past a refusal stops here: no test in this file reaches a database.
vi.mock("@/lib/crm/store/transaction", () => {
  const none = async () => {
    throw new Error("No database in this test.");
  };
  return { withCrmTransaction: none, withCrmRead: none };
});
import { GET, POST } from "@/app/api/crm/[[...path]]/route";

/* The map's requests. The route passes each body on whole and lets the
   store check it. `links/remove`, `links/sample`, `links/start` and
   `links/stop` are words, not link ids. */

const owner = "00000000-0000-4000-8000-0000000000aa";
const id = "11111111-1111-4111-8111-111111111111";
const undo = "22222222-2222-4222-8222-222222222222";
const empty = { people: [], links: [] };

function send(method: "GET" | "POST", path: string, sent?: unknown) {
  const request = new Request(`https://motion.test/api/crm/${path}`, {
    method,
    headers:
      sent === undefined ? undefined : { "Content-Type": "application/json" },
    body: sent === undefined ? undefined : JSON.stringify(sent),
  });
  return (method === "GET" ? GET : POST)(request, {
    params: Promise.resolve({ path: path.split("?")[0].split("/") }),
  });
}

beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: owner } });
  for (const fn of [...Object.values(fns), ...Object.values(reading)])
    fn.mockReset().mockResolvedValue({});
  fns.mapData.mockResolvedValue(empty);
});

describe("Map requests", () => {
  it("reads the map", async () => {
    const response = await send("GET", "map");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(empty);
  });
  it("adds a link with the body it was sent", async () => {
    const body = { a: id, b: undo };
    await send("POST", "links", body);
    expect(fns.addLink.mock.calls).toEqual([[body]]);
  });
  it("routes remove, undo and edit to their own functions", async () => {
    await send("POST", "links/remove", { ids: [id] });
    expect(fns.removeLinks.mock.calls).toEqual([[{ ids: [id] }]]);
    await send("POST", `links/${undo}/undo`, {});
    expect(fns.undoRemoveLinks.mock.calls).toEqual([[undo]]);
    await send("POST", `links/${id}/edit`, { thanked: "yes" });
    expect(fns.editLink.mock.calls).toEqual([[id, { thanked: "yes" }]]);
    expect(fns.addLink).not.toHaveBeenCalled();
  });
  it("routes sample and start", async () => {
    reading.introSample.mockResolvedValue({ rows: [] });
    const sampled = await send("POST", "links/sample", {});
    expect(sampled.status).toBe(200);
    expect(await sampled.json()).toEqual({ rows: [] });
    expect(reading.introSample.mock.calls).toEqual([[{}]]);
    await send("POST", "links/sample", { q: "Wendy" });
    expect(reading.introSample.mock.calls.at(-1)).toEqual([{ q: "Wendy" }]);
    reading.startIntroReading.mockResolvedValue({ ok: true });
    const started = await send("POST", "links/start", {});
    expect(await started.json()).toEqual({ ok: true });
    expect(reading.startIntroReading.mock.calls).toEqual([[]]);
    // Words, not link ids: nothing else is called.
    for (const fn of Object.values(fns)) expect(fn).not.toHaveBeenCalled();
    // Only a POST starts it.
    expect((await send("GET", "links/start")).status).toBe(404);
    expect(reading.startIntroReading).toHaveBeenCalledTimes(1);
  });
  it("routes stop", async () => {
    reading.stopIntroReading.mockResolvedValue({ ok: true });
    const stopped = await send("POST", "links/stop", {});
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toEqual({ ok: true });
    expect(reading.stopIntroReading.mock.calls).toEqual([[]]);
    // A word, not a link id, and nothing else is called.
    for (const fn of Object.values(fns)) expect(fn).not.toHaveBeenCalled();
    expect(reading.startIntroReading).not.toHaveBeenCalled();
    // Only a POST stops it, and with nothing after the word.
    expect((await send("GET", "links/stop")).status).toBe(404);
    await send("POST", "links/stop/edit", {});
    expect(reading.stopIntroReading).toHaveBeenCalledTimes(1);
  });
  it("is 401 signed out", async () => {
    auth.mockResolvedValue(null);
    expect((await send("GET", "map")).status).toBe(401);
    expect((await send("POST", "links", {})).status).toBe(401);
    for (const word of ["start", "stop", "sample", "remove"])
      expect((await send("POST", `links/${word}`, {})).status).toBe(401);
    expect(fns.mapData).not.toHaveBeenCalled();
    expect(fns.addLink).not.toHaveBeenCalled();
    for (const fn of Object.values(reading)) expect(fn).not.toHaveBeenCalled();
  });
  it("is 404 for an unknown links action, and calls nothing", async () => {
    expect((await send("POST", "links/x/nope", {})).status).toBe(404);
    expect((await send("POST", `links/${id}`, {})).status).toBe(404);
    for (const fn of [...Object.values(fns), ...Object.values(reading)])
      expect(fn).not.toHaveBeenCalled();
  });
});
