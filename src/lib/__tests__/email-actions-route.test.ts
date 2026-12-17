import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/* Spam on Today's cards moves a whole conversation to Gmail's Spam, and its
   Undo moves it back, through the route Move to folder uses. The route hands
   Gmail whatever labels it is given, so no Spam action of its own is needed;
   these tests keep it that way. */

const mocks = vi.hoisted(() => ({ auth: vi.fn(), moveThread: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: mocks.auth }));
vi.mock("@/lib/google-gmail", () => ({
  moveThreadToLabel: mocks.moveThread,
  moveToLabel: vi.fn(),
  toggleStar: vi.fn(),
  toggleThreadStar: vi.fn(),
  archiveMessage: vi.fn(),
  archiveThread: vi.fn(),
  trashMessage: vi.fn(),
  trashThread: vi.fn(),
  untrashMessage: vi.fn(),
  untrashThread: vi.fn(),
  setReadStatus: vi.fn(),
  setThreadReadStatus: vi.fn(),
}));
import { POST } from "@/app/api/email/actions/route";

const request = (body: unknown) =>
  new NextRequest("http://localhost/api/email/actions", {
    method: "POST",
    body: JSON.stringify(body),
  });
const toSpam = {
  threadId: "t1",
  targetType: "thread",
  action: "move",
  addLabelIds: ["SPAM"],
  removeLabelIds: ["INBOX"],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue(null);
  mocks.moveThread.mockResolvedValue(undefined);
});

describe("moving a conversation to Gmail's Spam and back", () => {
  it("requires a signed-in user before it touches Gmail", async () => {
    mocks.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await POST(request(toSpam))).status).toBe(401);
    expect(mocks.moveThread).not.toHaveBeenCalled();
  });
  it("puts the whole conversation in Spam and takes it out of the Inbox", async () => {
    const response = await POST(request(toSpam));
    expect(response.status).toBe(200);
    expect(mocks.moveThread).toHaveBeenCalledTimes(1);
    expect(mocks.moveThread).toHaveBeenCalledWith("t1", ["SPAM"], ["INBOX"]);
  });
  it("puts it back in the Inbox and takes it out of Spam", async () => {
    const response = await POST(
      request({ ...toSpam, addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] }),
    );
    expect(response.status).toBe(200);
    expect(mocks.moveThread).toHaveBeenCalledWith("t1", ["INBOX"], ["SPAM"]);
  });
  it("says how long to wait when Gmail limits the mailbox", async () => {
    mocks.moveThread.mockRejectedValue({ response: { status: 429 } });
    const response = await POST(request(toSpam));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      code: "GMAIL_QUOTA_EXCEEDED",
      error: expect.stringMatching(/^Gmail is temporarily rate-limiting this mailbox\. Wait \d+ seconds/),
    });
  });
});
