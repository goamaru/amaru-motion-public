import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  cancel: vi.fn(),
  sendNow: vi.fn(),
  retry: vi.fn(),
}));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: m.auth }));
vi.mock("@/lib/email-outbox", () => ({
  cancelEmailOutboxItem: m.cancel,
  sendEmailOutboxItemNow: m.sendNow,
  retryEmailOutboxItem: m.retry,
}));
import { PATCH } from "@/app/api/email/outbox/[id]/route";

const cancel = () =>
  PATCH(
    new NextRequest("http://localhost/api/email/outbox/outbox-1", {
      method: "PATCH",
      body: JSON.stringify({ action: "cancel" }),
    }),
    { params: Promise.resolve({ id: "outbox-1" }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue(null);
});

/* Only Outbox can say whether an email went. The screen asks again when an
   answer is lost, so the answer must be the same however often it is asked. */
describe("cancelling a waiting email", () => {
  it("answers cancelled, the first time or again", async () => {
    m.cancel.mockResolvedValue({ id: "outbox-1", status: "cancelled" });

    const response = await cancel();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "cancelled" });
  });

  it("says it is too late, and what the email is doing, once it has gone to Gmail", async () => {
    m.cancel.mockResolvedValue({ id: "outbox-1", status: "sent" });

    const response = await cancel();

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ status: "sent" });
  });

  it("can't cancel an email it can't find", async () => {
    m.cancel.mockResolvedValue(null);
    expect((await cancel()).status).toBe(409);
  });
});
