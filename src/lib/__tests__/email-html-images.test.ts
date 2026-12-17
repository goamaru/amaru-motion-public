/** @vitest-environment jsdom */

import { describe, expect, it } from "vitest";
import { sanitizeEmailHtmlForDisplay } from "../email-html";

const INLINE_OPTIONS = {
  messageId: "message-1",
  attachments: [
    {
      attachmentId: "logo-attachment",
      mimeType: "image/png",
      contentId: "signature-logo",
    },
  ],
};

describe("reading-pane images", () => {
  /* A tracking pixel exists to record the reader's IP address and the moment
     they opened the message. Loading it from Motion gives the sender neither. */
  it("fetches a sender's image through Motion rather than from the sender", () => {
    const html = sanitizeEmailHtmlForDisplay(
      '<img src="https://tracker.example/pixel.gif">'
    );

    expect(html).toContain("/api/email/image?url=");
    expect(html).not.toContain('src="https://tracker.example/pixel.gif"');
  });

  it("keeps the original URL intact inside the proxy parameter", () => {
    const html = sanitizeEmailHtmlForDisplay(
      '<img src="https://cdn.example/p.gif?campaign=7&user=abc">'
    );

    expect(html).toContain(
      encodeURIComponent("https://cdn.example/p.gif?campaign=7&user=abc")
    );
  });

  it("withholds the Referer, which would name the message being read", () => {
    const html = sanitizeEmailHtmlForDisplay('<img src="http://cdn.example/a.png">');

    expect(html).toContain('referrerpolicy="no-referrer"');
  });

  it("proxies plain http images too, not only https ones", () => {
    const html = sanitizeEmailHtmlForDisplay('<img src="http://cdn.example/a.png">');

    expect(html).toContain("/api/email/image?url=");
  });

  /* Inline images are already served from Motion's own attachment endpoint,
     so there is nothing to proxy and no sender to hide from. */
  it("leaves an inline attachment image pointing at its attachment", () => {
    const html = sanitizeEmailHtmlForDisplay(
      '<img src="cid:signature-logo">',
      INLINE_OPTIONS
    );

    expect(html).toContain("/api/email/message-1/attachments/logo-attachment");
    expect(html).not.toContain("/api/email/image?url=");
  });

  it("drops an image source that is not a web address", () => {
    const html = sanitizeEmailHtmlForDisplay('<img src="file:///etc/passwd">');

    expect(html).not.toContain("file:///etc/passwd");
  });

  it("still refuses a script the sender embedded", () => {
    const html = sanitizeEmailHtmlForDisplay(
      '<img src="https://cdn.example/a.png"><script>steal()</script>'
    );

    expect(html).not.toContain("steal()");
  });
});
