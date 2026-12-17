import { describe, expect, it } from "vitest";
import { parseEmailRequest } from "@/lib/email-request";

function multipartRequest(formData: FormData): Request {
  return new Request("http://motion.local/api/email/drafts/d1", {
    method: "PATCH",
    body: formData,
  });
}

describe("parseEmailRequest draft attachments", () => {
  it("leaves attachment retention unspecified for older callers", async () => {
    const formData = new FormData();
    formData.set("to", "person@example.com");

    const parsed = await parseEmailRequest(multipartRequest(formData));

    expect(parsed.keepAttachmentIds).toBeUndefined();
  });

  it("distinguishes remove-all from an omitted attachment selection", async () => {
    const formData = new FormData();
    formData.set("attachmentSelection", "provided");

    const parsed = await parseEmailRequest(multipartRequest(formData));

    expect(parsed.keepAttachmentIds).toEqual([]);
  });

  it("retains exactly the Gmail attachment ids selected by the editor", async () => {
    const formData = new FormData();
    formData.set("attachmentSelection", "provided");
    formData.append("keepAttachmentIds", "attachment-1");
    formData.append("keepAttachmentIds", "attachment-2");

    const parsed = await parseEmailRequest(multipartRequest(formData));

    expect(parsed.keepAttachmentIds).toEqual(["attachment-1", "attachment-2"]);
  });
});
