import { describe, expect, it } from "vitest";
import {
  extractMessageAttachments,
  normalizeCidReference,
  normalizeContentId,
  partitionMessageAttachments,
} from "../gmail-message-parts";

describe("normalizeContentId", () => {
  it("removes MIME angle brackets and surrounding whitespace", () => {
    expect(normalizeContentId("  <hero-image@example.com>  ")).toBe(
      "hero-image@example.com"
    );
  });
});

describe("extractMessageAttachments", () => {
  it("finds regular and inline attachments throughout a nested multipart tree", () => {
    const attachments = extractMessageAttachments({
      parts: [
        {
          mimeType: "multipart/related",
          parts: [
            {
              mimeType: "text/html",
              body: { size: 120 },
            },
            {
              mimeType: "image/png",
              filename: "banner.png",
              headers: [{ name: "Content-ID", value: "<banner-123>" }],
              body: { attachmentId: "inline-attachment", size: 4200 },
            },
          ],
        },
        {
          mimeType: "application/pdf",
          filename: "agenda.pdf",
          body: { attachmentId: "regular-attachment", size: 9000 },
        },
      ],
    });

    expect(attachments).toEqual([
      {
        attachmentId: "inline-attachment",
        filename: "banner.png",
        mimeType: "image/png",
        size: 4200,
        contentId: "banner-123",
      },
      {
        attachmentId: "regular-attachment",
        filename: "agenda.pdf",
        mimeType: "application/pdf",
        size: 9000,
      },
    ]);
  });

  it("keeps a Content-ID image even when Gmail provides no filename", () => {
    expect(
      extractMessageAttachments({
        parts: [
          {
            mimeType: "image/jpeg",
            headers: [{ name: "content-id", value: "<photo-456>" }],
            body: { attachmentId: "photo-attachment", size: 1234 },
          },
        ],
      })
    ).toEqual([
      {
        attachmentId: "photo-attachment",
        filename: "inline-image-1.jpg",
        mimeType: "image/jpeg",
        size: 1234,
        contentId: "photo-456",
      },
    ]);
  });

  it("retains the Content-Disposition Gmail sent for the part", () => {
    expect(
      extractMessageAttachments({
        parts: [
          {
            mimeType: "application/pdf",
            filename: "agenda.pdf",
            headers: [
              { name: "Content-Disposition", value: 'attachment; filename="agenda.pdf"' },
            ],
            body: { attachmentId: "regular-attachment", size: 9000 },
          },
          {
            mimeType: "image/png",
            filename: "logo.png",
            headers: [{ name: "content-disposition", value: "inline" }],
            body: { attachmentId: "inline-attachment", size: 1200 },
          },
        ],
      }).map((attachment) => attachment.disposition)
    ).toEqual(["attachment", "inline"]);
  });
});

/** The CliftonStrengths PDF that production dropped: Gmail marked it
 *  `Content-Disposition: attachment` and *also* gave it a Content-ID. */
const CARIN_PDF_PAYLOAD = {
  parts: [
    {
      mimeType: "multipart/alternative",
      parts: [{ mimeType: "text/html", body: { size: 2400 } }],
    },
    {
      mimeType: "application/pdf",
      filename: "Knowles-Carin-Isabel-SF_TOP_5.pdf",
      headers: [
        {
          name: "Content-Disposition",
          value: 'attachment; filename="Knowles-Carin-Isabel-SF_TOP_5.pdf"',
        },
        { name: "Content-ID", value: "<f_abc123xyz>" },
      ],
      body: { attachmentId: "carin-pdf-attachment", size: 249_271 },
    },
  ],
};

describe("partitionMessageAttachments", () => {
  it("keeps a Content-Disposition: attachment file downloadable despite its Content-ID", () => {
    const attachments = extractMessageAttachments(CARIN_PDF_PAYLOAD);
    const { downloadable, inline } = partitionMessageAttachments(
      attachments,
      "<p>Here are the results.</p>"
    );

    expect(downloadable).toEqual([
      {
        attachmentId: "carin-pdf-attachment",
        filename: "Knowles-Carin-Isabel-SF_TOP_5.pdf",
        mimeType: "application/pdf",
        size: 249_271,
        contentId: "f_abc123xyz",
        disposition: "attachment",
      },
    ]);
    expect(inline).toEqual([]);
  });

  it("hides an image the HTML body actually renders through a cid: reference", () => {
    const attachments = extractMessageAttachments({
      parts: [
        {
          mimeType: "image/png",
          filename: "logo.png",
          headers: [
            { name: "Content-ID", value: "<signature-logo>" },
            { name: "Content-Disposition", value: "inline" },
          ],
          body: { attachmentId: "logo-attachment", size: 1200 },
        },
      ],
    });

    const { downloadable, inline } = partitionMessageAttachments(
      attachments,
      '<p>Thanks!</p><img src="cid:signature-logo" alt="">'
    );

    expect(downloadable).toEqual([]);
    expect(inline.map((attachment) => attachment.filename)).toEqual(["logo.png"]);
  });

  it("still offers an inline part the body never references, rather than losing it", () => {
    const attachments = extractMessageAttachments({
      parts: [
        {
          mimeType: "image/png",
          filename: "orphan.png",
          headers: [
            { name: "Content-ID", value: "<never-referenced>" },
            { name: "Content-Disposition", value: "inline" },
          ],
          body: { attachmentId: "orphan-attachment", size: 800 },
        },
      ],
    });

    const { downloadable } = partitionMessageAttachments(
      attachments,
      "<p>No images here.</p>"
    );

    expect(downloadable.map((attachment) => attachment.filename)).toEqual([
      "orphan.png",
    ]);
  });

  it("matches a cid: reference that is percent-encoded or differently cased", () => {
    const attachments = extractMessageAttachments({
      parts: [
        {
          mimeType: "image/png",
          filename: "hero.png",
          headers: [
            { name: "Content-ID", value: "<Hero Image@example.com>" },
            { name: "Content-Disposition", value: "inline" },
          ],
          body: { attachmentId: "hero-attachment", size: 3000 },
        },
      ],
    });

    const { downloadable, inline } = partitionMessageAttachments(
      attachments,
      '<img src="cid:hero%20image@EXAMPLE.com">'
    );

    expect(downloadable).toEqual([]);
    expect(inline).toHaveLength(1);
  });

  it("treats a part with no Content-ID as downloadable whatever the body says", () => {
    const attachments = extractMessageAttachments({
      parts: [
        {
          mimeType: "application/pdf",
          filename: "contract.pdf",
          body: { attachmentId: "contract-attachment", size: 5000 },
        },
      ],
    });

    expect(
      partitionMessageAttachments(attachments, '<img src="cid:anything">')
        .downloadable
    ).toHaveLength(1);
  });
});

describe("normalizeCidReference", () => {
  it("decodes a percent-encoded cid: URL down to its Content-ID", () => {
    expect(normalizeCidReference("hero%20image@example.com")).toBe(
      "hero image@example.com"
    );
  });

  it("leaves a malformed percent escape intact instead of throwing", () => {
    expect(normalizeCidReference("<broken%zz>")).toBe("broken%zz");
  });
});
