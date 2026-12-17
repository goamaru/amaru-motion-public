import { beforeEach, describe, expect, it, vi } from "vitest";

const { getMessage, getAttachment } = vi.hoisted(() => ({
  getMessage: vi.fn(),
  getAttachment: vi.fn(),
}));

vi.mock("@/lib/google-gmail", () => ({ getMessage, getAttachment }));

import { loadGmailAttachmentsForHubSpot } from "@/lib/hubspot-email-attachments";

beforeEach(() => {
  getMessage.mockReset();
  getAttachment.mockReset();
});

describe("loadGmailAttachmentsForHubSpot", () => {
  it("downloads every attachment using authoritative Gmail metadata", async () => {
    getMessage.mockResolvedValue({
      attachments: [
        {
          attachmentId: "attachment-1",
          filename: "proposal.pdf",
          mimeType: "application/pdf",
          size: 8,
        },
        {
          attachmentId: "attachment-2",
          filename: "budget.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          size: 6,
        },
      ],
    });
    getAttachment
      .mockResolvedValueOnce(Buffer.from("proposal"))
      .mockResolvedValueOnce(Buffer.from("budget"));

    await expect(loadGmailAttachmentsForHubSpot("message-1")).resolves.toEqual([
      {
        filename: "proposal.pdf",
        mimeType: "application/pdf",
        content: Buffer.from("proposal"),
      },
      {
        filename: "budget.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        content: Buffer.from("budget"),
      },
    ]);

    expect(getMessage).toHaveBeenCalledWith("message-1");
    expect(getAttachment.mock.calls).toEqual([
      ["message-1", "attachment-1"],
      ["message-1", "attachment-2"],
    ]);
  });
});
