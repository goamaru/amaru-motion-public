import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  refreshThread: vi.fn(),
  getThread: vi.fn(),
  getThreadSummaries: vi.fn(),
}));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: m.auth }));
vi.mock("@/lib/google-gmail", () => ({
  refreshGmailThread: m.refreshThread,
  getThread: m.getThread,
  getThreadSummaries: m.getThreadSummaries,
}));
import { GET } from "@/app/api/email/thread/[threadId]/route";

const read = (query = "") =>
  GET(new Request(`http://localhost/api/email/thread/thread-1${query}`), {
    params: Promise.resolve({ threadId: "thread-1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue(null);
  m.refreshThread.mockResolvedValue(undefined);
  m.getThread.mockResolvedValue([{ id: "msg-1" }]);
});

/* Right after Motion sends a reply, the conversation must come from Gmail, not
   from a copy another server instance kept from before the send. */
describe("fresh thread reads", () => {
  it("drops the cached copy before reading, and lets nothing cache the answer", async () => {
    const response = await read("?fresh=1");

    expect(response.status).toBe(200);
    expect(m.refreshThread).toHaveBeenCalledWith("thread-1");
    expect(m.refreshThread.mock.invocationCallOrder[0]).toBeLessThan(
      m.getThread.mock.invocationCallOrder[0]
    );
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual([{ id: "msg-1" }]);
  });

  it("keeps the short cache for ordinary reads", async () => {
    expect((await read()).status).toBe(200);
    expect(m.refreshThread).not.toHaveBeenCalled();
    expect(m.getThread).toHaveBeenCalledWith("thread-1");
  });

  it("requires sign-in before touching the mailbox", async () => {
    m.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await read("?fresh=1")).status).toBe(401);
    expect(m.refreshThread).not.toHaveBeenCalled();
  });
});
