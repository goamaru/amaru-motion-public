import { describe, expect, it } from "vitest";
import {
  ensureHtmlEmailBody,
  htmlToPlainText,
  parseMailtoLink,
  plainTextToHtml,
} from "@/lib/email-format";

describe("email formatting", () => {
  it("turns a plain outgoing body into HTML", () => {
    expect(ensureHtmlEmailBody("Hello\nthere")).toBe("<p>Hello<br/>there</p>");
    expect(ensureHtmlEmailBody("<p>Hello</p>")).toBe("<p>Hello</p>");
    expect(ensureHtmlEmailBody("  ")).toBe("");
    expect(plainTextToHtml("One\n\nTwo")).toBe("<p>One</p><p>Two</p>");
  });

  it("drops email head boilerplate when extracting message text", () => {
    expect(
      htmlToPlainText(
        "<html><head>Office namespace text<style>.x { color: red }</style></head><body><p>Actual message</p></body></html>",
      ),
    ).toBe("Actual message");
  });

  // Incoming mail reaches this on the server when the AI drafts a reply, so a
  // hostile body must not be able to stall the request. The old regexes were
  // quadratic: these inputs took many seconds; linear code takes milliseconds.
  it("stays fast on a huge run of spaces that never reaches a line break", () => {
    const body = `<p>a${" ".repeat(200_000)}b</p><p>c   </p>`;

    const started = performance.now();
    const text = htmlToPlainText(body);

    expect(performance.now() - started).toBeLessThan(2_000);
    expect(text).toBe(`a${" ".repeat(200_000)}b\nc`);
  });

  it("stays fast on a flood of unclosed angle brackets", () => {
    const body = `${"<".repeat(200_000)}text`;

    const started = performance.now();
    const text = htmlToPlainText(body);

    expect(performance.now() - started).toBeLessThan(2_000);
    expect(text).toBe(body);
  });

  it("parses mailto fields for Motion's composer", () => {
    expect(
      parseMailtoLink(
        "mailto:elsagreenbank%40gmail.com?cc=team%40example.com&subject=Hello%20there&body=Can%20we%20talk%3F"
      )
    ).toEqual({
      to: "elsagreenbank@gmail.com",
      cc: "team@example.com",
      subject: "Hello there",
      body: "Can we talk?",
    });
  });

  it("ignores ordinary web links", () => {
    expect(parseMailtoLink("https://example.com")).toBeNull();
  });
});
