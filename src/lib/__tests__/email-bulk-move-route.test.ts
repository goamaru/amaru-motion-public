import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), move: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: mocks.auth }));
vi.mock("@/lib/google-gmail", () => ({ moveThreadToLabel: mocks.move, archiveThread: vi.fn(), setThreadReadStatus: vi.fn(), trashThread: vi.fn(), untrashThread: vi.fn() }));
import { POST } from "@/app/api/email/actions/bulk/route";
const targets = [{ messageId: "m1", threadId: "t1" }, { messageId: "m2", threadId: "t2" }];
const request = (body: unknown) => new NextRequest("http://localhost/api/email/actions/bulk", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue(null); mocks.move.mockResolvedValue(undefined); });
describe("bulk move", () => {
  it("requires authentication before modifying Gmail", async () => {
    mocks.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await POST(request({ action: "move", labelId: "Label_clients", targets }))).status).toBe(401);
    expect(mocks.move).not.toHaveBeenCalled();
  });
  it.each([undefined, "", "TRASH", ["Label_clients"], "Label_x\nINBOX"])("rejects invalid destination %s without a mutation", async labelId => {
    expect((await POST(request({ action: "move", labelId, targets }))).status).toBe(400);
    expect(mocks.move).not.toHaveBeenCalled();
  });
  it("moves into a custom folder and removes Inbox", async () => {
    const res = await POST(request({ action: "move", labelId: "Label_clients", targets }));
    expect((await res.json()).succeededThreadIds).toEqual(["t1", "t2"]);
    expect(mocks.move).toHaveBeenCalledWith("t1", ["Label_clients"], ["INBOX"]);
  });
  it("does not remove Inbox when moving back to Inbox", async () => {
    await POST(request({ action: "move", labelId: "INBOX", targets }));
    expect(mocks.move).toHaveBeenCalledWith("t1", ["INBOX"], []);
  });
  it("reports partial success so only failed conversations need retrying", async () => {
    mocks.move.mockImplementation(async (id: string) => { if (id === "t2") throw new Error("retry"); });
    const res = await POST(request({ action: "move", labelId: "Label_clients", targets }));
    expect(await res.json()).toMatchObject({ ok: false, succeededThreadIds: ["t1"], failedThreadIds: ["t2"] });
  });
});

it("returns cooldown details alongside actual bulk successes", async () => {
  mocks.move.mockImplementation(async (id: string) => { if (id === "t2") throw { response: { status: 429 } }; });
  const res = await POST(request({ action: "move", labelId: "Label_clients", targets }));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 10, succeededThreadIds: ["t1"], failedThreadIds: ["t2"] });
});
it("returns 429 with Retry-After when no bulk changes were confirmed", async () => {
  mocks.move.mockRejectedValue({ response: { status: 429 } });
  const res = await POST(request({ action: "move", labelId: "Label_clients", targets }));
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toBe("10");
});
