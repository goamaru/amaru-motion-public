/** @vitest-environment jsdom */

import { describe, expect, it } from "vitest";
import { buildForwardQuote } from "../email-forward";

const ORIGINAL = {
  from: "Carin Knowles <carin@example.com>",
  date: "Mon, 27 Jul 2026 09:00:00 -0400",
  subject: "CliftonStrengths results",
  to: "arturo@goamaru.com",
};

describe("buildForwardQuote", () => {
  it("keeps the sender's markup instead of flattening it to text", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      html: "<p>Here are the <strong>results</strong>.</p><ul><li>One</li></ul>",
    });

    expect(quote).toContain("<strong>results</strong>");
    expect(quote).toContain("<li>One</li>");
  });

  it("keeps a table, which a plain-text forward would destroy", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      html: "<table><tr><td>Theme</td><td>Rank</td></tr></table>",
    });

    expect(quote).toContain("<table>");
    expect(quote).toContain("<td>Theme</td>");
  });

  it("carries the attribution Gmail puts above a forward", () => {
    const quote = buildForwardQuote({ ...ORIGINAL, html: "<p>Body</p>" });

    expect(quote).toContain("---------- Forwarded message ----------");
    expect(quote).toContain("Carin Knowles &lt;carin@example.com&gt;");
    expect(quote).toContain("CliftonStrengths results");
    expect(quote).toContain("Mon, 27 Jul 2026 09:00:00 -0400");
  });

  it("names the Cc recipients when the original had them", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      cc: "ashley@boston.gov",
      html: "<p>Body</p>",
    });

    expect(quote).toContain("ashley@boston.gov");
  });

  it("leaves out the Cc line entirely when there was none", () => {
    expect(buildForwardQuote({ ...ORIGINAL, html: "<p>Body</p>" })).not.toContain("Cc:");
  });

  /* Header values come from the sender, so they are content, not markup. */
  it("escapes a header that contains markup rather than rendering it", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      subject: "<img src=x onerror=alert(1)>",
      html: "<p>Body</p>",
    });

    expect(quote).not.toContain("<img src=x");
    expect(quote).toContain("&lt;img src=x");
  });

  it("turns a plain-text original into markup rather than inlining it raw", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      html: "",
      text: "Line one\nLine two",
    });

    expect(quote).toContain("Line one");
    expect(quote).toContain("Line two");
    expect(quote).not.toContain("Line one\nLine two");
  });

  /* The cid: targets must survive: the original inline images are re-attached
     to the forward with their Content-IDs, and these references are what join
     the two back together. */
  it("leaves inline image references pointing at their attachments", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      html: '<p>See below</p><img src="cid:signature-logo">',
    });

    expect(quote).toContain('src="cid:signature-logo"');
  });

  it("drops a script the original carried", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      html: "<p>Body</p><script>steal()</script>",
    });

    expect(quote).not.toContain("steal()");
    expect(quote).toContain("<p>Body</p>");
  });

  it("drops an inline event handler the original carried", () => {
    const quote = buildForwardQuote({
      ...ORIGINAL,
      html: '<p onclick="steal()">Body</p>',
    });

    expect(quote).not.toContain("onclick");
  });
});
