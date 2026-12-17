import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), owner: vi.fn(), queryOne: vi.fn(), getMessage: vi.fn(),
  list: vi.fn(), add: vi.fn(), remove: vi.fn(),
}));
vi.mock("@/lib/auth-guard", () => ({ withAuthenticatedUser: mocks.auth }));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId: mocks.owner }));
vi.mock("@/lib/db", () => ({ queryOne: mocks.queryOne }));
vi.mock("@/lib/google-gmail", () => ({
  getMessage: mocks.getMessage,
  isGoogleApiNotFound: (error: { response?: { status?: number } }) => error?.response?.status === 404,
}));
vi.mock("@/lib/task-email-links", () => ({ listTaskEmailLinks: mocks.list, addTaskEmailLink: mocks.add, removeTaskEmailLink: mocks.remove }));
import { DELETE, GET, POST } from "@/app/api/tasks/[id]/emails/route";

const taskId = "00000000-0000-4000-8000-000000000001";
const context = () => ({ params: Promise.resolve({ id: taskId }) });
const request = (body: unknown) => new Request(`http://localhost/api/tasks/${taskId}/emails`, { method: "POST", body: JSON.stringify(body) });
const message = { id: "m1", threadId: "t1", subject: "Real subject", body: "Full private body" };
const link = { messageId: "m1", threadId: "t1", subject: "Real subject", from: "Dana", to: "Me", date: "Today", snippet: "Actual preview", attachmentCount: 0, createdAt: "2026-10-22T12:00:00Z" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockImplementation((work: () => Promise<Response>) => work());
  mocks.owner.mockResolvedValue("owner");
  mocks.queryOne.mockResolvedValue({ id: taskId });
  mocks.getMessage.mockResolvedValue(message);
  mocks.list.mockResolvedValue([link]);
  mocks.add.mockResolvedValue(link);
  mocks.remove.mockResolvedValue(undefined);
});

describe("task email routes", () => {
  it.each([GET, POST, DELETE])("requires authentication before accessing task/mail metadata", async (method) => {
    mocks.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await method(request({ messageId: "m1" }), context())).status).toBe(401);
    expect(mocks.queryOne).not.toHaveBeenCalled();
    expect(mocks.getMessage).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("fails closed when a session cannot resolve its account", async () => {
    mocks.owner.mockRejectedValue(new Error("No signed-in user"));
    expect((await GET(request({}), context())).status).toBe(401);
    expect(mocks.queryOne).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it.each([GET, POST, DELETE])("rejects a missing task before touching Gmail or links", async (method) => {
    mocks.queryOne.mockResolvedValue(null);
    expect((await method(request({ messageId: "m1" }), context())).status).toBe(404);
    expect(mocks.getMessage).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("rejects malformed task IDs without a database lookup", async () => {
    expect((await GET(request({}), { params: Promise.resolve({ id: "not-a-uuid" }) })).status).toBe(400);
    expect(mocks.queryOne).not.toHaveBeenCalled();
  });

  it("returns metadata privately without reading message bodies", async () => {
    const response = await GET(request({}), context());
    expect(await response.json()).toEqual([link]);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.list).toHaveBeenCalledWith(taskId);
    expect(mocks.getMessage).not.toHaveBeenCalled();
  });

  it("derives trusted link metadata from Gmail and ignores browser-supplied owner/body/task fields", async () => {
    const response = await POST(request({ messageId: "m1", userId: "other-user", subject: "Fake", body: "Fake", source_ref: "overwrite", description: "overwrite" }), context());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(link);
    expect(mocks.getMessage).toHaveBeenCalledWith("m1");
    expect(mocks.add).toHaveBeenCalledWith(taskId, message);
    expect(mocks.queryOne).toHaveBeenCalledExactlyOnceWith("SELECT id FROM tasks WHERE id = $1", [taskId]);
  });

  it.each([undefined, "", "m\n1", "../m1", 17, "a".repeat(129)])("rejects invalid message IDs: %s", async (messageId) => {
    expect((await POST(request({ messageId }), context())).status).toBe(400);
    expect(mocks.getMessage).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON", async () => {
    const req = new Request("http://localhost", { method: "POST", body: "{" });
    expect((await POST(req, context())).status).toBe(400);
    expect(mocks.getMessage).not.toHaveBeenCalled();
  });

  it("does not add an inaccessible or missing email", async () => {
    mocks.getMessage.mockRejectedValue({ response: { status: 404 } });
    expect((await POST(request({ messageId: "missing" }), context())).status).toBe(404);
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("returns an actionable reconnect response", async () => {
    mocks.getMessage.mockRejectedValue(new Error("invalid_grant"));
    const response = await POST(request({ messageId: "m1" }), context());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "GOOGLE_REAUTH_REQUIRED" });
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("preserves Gmail cooldown responses", async () => {
    mocks.getMessage.mockRejectedValue({ response: { status: 429 } });
    const response = await POST(request({ messageId: "m1" }), context());
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("10");
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("only removes the link and succeeds even if Gmail is disconnected", async () => {
    mocks.getMessage.mockRejectedValue(new Error("invalid_grant"));
    const response = await DELETE(new Request(`http://localhost/api/tasks/${taskId}/emails?messageId=m1`), context());
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.remove).toHaveBeenCalledWith(taskId, "m1");
    expect(mocks.getMessage).not.toHaveBeenCalled();
    expect(mocks.queryOne).toHaveBeenCalledTimes(1);
  });

  it("validates unlink identifiers", async () => {
    expect((await DELETE(new Request("http://localhost"), context())).status).toBe(400);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("reports a task deleted during attachment without claiming success", async () => {
    mocks.add.mockRejectedValue({ code: "23503" });
    expect((await POST(request({ messageId: "m1" }), context())).status).toBe(404);
  });
});
