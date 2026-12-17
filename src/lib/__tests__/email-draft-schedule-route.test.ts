import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  requireAuth,
  getDraftForDelivery,
  deleteDraft,
  queueEmail,
  cancelEmailOutboxItem,
} = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getDraftForDelivery: vi.fn(),
  deleteDraft: vi.fn(),
  queueEmail: vi.fn(),
  cancelEmailOutboxItem: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/google-gmail", () => ({ getDraftForDelivery, deleteDraft }));
vi.mock("@/lib/email-outbox", () => ({ queueEmail, cancelEmailOutboxItem }));

import { POST } from "@/app/api/email/drafts/[id]/schedule/route";

const delivery = {
  draft: {
    draftId: "draft-1",
    messageId: "message-1",
    to: "Vanessa <vanessa@example.com>",
    cc: "",
    subject: "Intro",
    body: "<p>Hello Vanessa</p>",
    threadId: "thread-1",
    inReplyTo: "<original@example.com>",
    references: "<original@example.com>",
    mode: "reply" as const,
    attachments: [],
  },
  attachments: [
    {
      filename: "image001.gif",
      mimeType: "image/gif",
      content: Buffer.from("gif"),
      contentId: "image001",
    },
  ],
};

beforeEach(() => {
  requireAuth.mockReset();
  getDraftForDelivery.mockReset();
  deleteDraft.mockReset();
  queueEmail.mockReset();
  cancelEmailOutboxItem.mockReset();
  requireAuth.mockResolvedValue(null);
  getDraftForDelivery.mockResolvedValue(delivery);
  queueEmail.mockResolvedValue({ id: "outbox-1", status: "queued" });
  deleteDraft.mockResolvedValue(undefined);
});

describe("schedule Gmail draft route", () => {
  it("durably queues the edited draft before removing it from Gmail", async () => {
    const response = await POST(new Request("http://motion.local"), {
      params: Promise.resolve({ id: "draft-1" }),
    });

    expect(response.status).toBe(201);
    expect(queueEmail).toHaveBeenCalledWith({
      to: delivery.draft.to,
      cc: undefined,
      subject: delivery.draft.subject,
      body: "Hello Vanessa",
      htmlBody: delivery.draft.body,
      attachments: delivery.attachments,
      threadId: delivery.draft.threadId,
      inReplyTo: delivery.draft.inReplyTo,
      references: delivery.draft.references,
      mode: "reply",
      delaySeconds: 60,
    });
    expect(deleteDraft).toHaveBeenCalledWith("draft-1");
    expect(cancelEmailOutboxItem).not.toHaveBeenCalled();
  });

  it("cancels the queued send if Gmail draft cleanup fails", async () => {
    deleteDraft.mockRejectedValueOnce(new Error("Gmail delete failed"));

    const response = await POST(new Request("http://motion.local"), {
      params: Promise.resolve({ id: "draft-1" }),
    });

    expect(response.status).toBe(500);
    expect(cancelEmailOutboxItem).toHaveBeenCalledWith("outbox-1");
  });

  it("refuses a draft with nobody to send it to, and leaves the draft in Gmail", async () => {
    getDraftForDelivery.mockResolvedValueOnce({
      ...delivery,
      draft: { ...delivery.draft, to: "", cc: "", bcc: "" },
    });

    const response = await POST(new Request("http://motion.local"), {
      params: Promise.resolve({ id: "draft-1" }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Add someone to send this to." });
    expect(queueEmail).not.toHaveBeenCalled();
    expect(deleteDraft).not.toHaveBeenCalled();
  });

  it("does not send a new message into Gmail's provisional draft thread", async () => {
    getDraftForDelivery.mockResolvedValueOnce({
      ...delivery,
      draft: {
        ...delivery.draft,
        mode: "new",
        inReplyTo: undefined,
        references: undefined,
      },
    });

    const response = await POST(new Request("http://motion.local"), {
      params: Promise.resolve({ id: "draft-1" }),
    });

    expect(response.status).toBe(201);
    expect(queueEmail).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: undefined, mode: "new" })
    );
  });

  it("queues an absolute future delivery time when one is supplied", async () => {
    const sendAt = "2030-01-02T15:30:00.000Z";
    const response = await POST(
      new Request("http://motion.local", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sendAt }),
      }),
      { params: Promise.resolve({ id: "draft-1" }) }
    );

    expect(response.status).toBe(201);
    expect(queueEmail).toHaveBeenCalledWith(
      expect.objectContaining({ sendAt })
    );
  });
});
