import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  emailBodyToParagraphs,
  safeHref,
  type EmailBodyParagraph,
} from "../email-body-to-paragraphs";

/** Flattens a paragraph to the text a reader would actually see. */
function textOf(paragraph: EmailBodyParagraph): string {
  return paragraph.segments
    .map((segment) => {
      if (segment.kind === "break") return "\n";
      return segment.text;
    })
    .join("");
}

function allText(body: string): string {
  return emailBodyToParagraphs(body).map(textOf).join("\n\n");
}

function linksOf(body: string): Array<{ text: string; href: string }> {
  return emailBodyToParagraphs(body).flatMap((paragraph) =>
    paragraph.segments.flatMap((segment) =>
      segment.kind === "link" ? [{ text: segment.text, href: segment.href }] : []
    )
  );
}

describe("emailBodyToParagraphs — empty bodies", () => {
  it("returns no paragraphs for an empty body", () => {
    expect(emailBodyToParagraphs("")).toEqual([]);
  });

  it("returns no paragraphs for whitespace / null / undefined", () => {
    expect(emailBodyToParagraphs("   \n\n \t ")).toEqual([]);
    expect(emailBodyToParagraphs(null)).toEqual([]);
    expect(emailBodyToParagraphs(undefined)).toEqual([]);
  });

  it("returns no paragraphs for HTML that carries no prose", () => {
    expect(emailBodyToParagraphs('<div><img src="x.png"><br></div>')).toEqual([]);
  });
});

describe("emailBodyToParagraphs — plain-text passthrough", () => {
  it("splits blank-line-separated text into paragraphs", () => {
    const paragraphs = emailBodyToParagraphs(
      "Hi there,\n\nI read through the latest draft last night.\n\nRegards, James"
    );
    expect(paragraphs).toHaveLength(3);
    expect(textOf(paragraphs[0])).toBe("Hi there,");
    expect(textOf(paragraphs[1])).toBe("I read through the latest draft last night.");
    expect(textOf(paragraphs[2])).toBe("Regards, James");
  });

  it("keeps a lone newline as a soft break inside one paragraph", () => {
    const paragraphs = emailBodyToParagraphs("Regards,\nJames Whitfield");
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0].segments.map((s) => s.kind)).toEqual(["text", "break", "text"]);
    expect(textOf(paragraphs[0])).toBe("Regards,\nJames Whitfield");
  });

  it("collapses runs of spaces and tabs but preserves paragraph structure", () => {
    const paragraphs = emailBodyToParagraphs("Hello    \t  world\n\n\n\nSecond");
    expect(paragraphs).toHaveLength(2);
    expect(textOf(paragraphs[0])).toBe("Hello world");
    expect(textOf(paragraphs[1])).toBe("Second");
  });

  it("autolinks bare URLs and email addresses in plain text", () => {
    const links = linksOf("Read it at https://weeklyledger.com/issue-12 or mail hello@weeklyledger.com.");
    expect(links).toEqual([
      { text: "https://weeklyledger.com/issue-12", href: "https://weeklyledger.com/issue-12" },
      { text: "hello@weeklyledger.com", href: "mailto:hello@weeklyledger.com" },
    ]);
  });

  it("does not swallow the sentence punctuation after a bare URL", () => {
    const paragraphs = emailBodyToParagraphs("See https://example.com/a.");
    expect(textOf(paragraphs[0])).toBe("See https://example.com/a.");
    expect(linksOf("See https://example.com/a.")[0].href).toBe("https://example.com/a");
  });

  it("treats prose containing a stray '<' as plain text, not HTML", () => {
    expect(allText("if a < b and c > d then stop")).toBe("if a < b and c > d then stop");
  });
});

describe("emailBodyToParagraphs — HTML to paragraphs", () => {
  it("converts block elements into separate paragraphs", () => {
    const paragraphs = emailBodyToParagraphs(
      "<div><p>Hi there,</p><p>I left notes in the margins.</p></div>"
    );
    expect(paragraphs).toHaveLength(2);
    expect(textOf(paragraphs[0])).toBe("Hi there,");
    expect(textOf(paragraphs[1])).toBe("I left notes in the margins.");
  });

  it("keeps <br> as a soft break rather than a new paragraph", () => {
    const paragraphs = emailBodyToParagraphs("<p>Regards,<br/>Elena</p>");
    expect(paragraphs).toHaveLength(1);
    expect(textOf(paragraphs[0])).toBe("Regards,\nElena");
  });

  it("keeps the words but drops inline decoration tags", () => {
    expect(allText("<p>The <strong>best</strong> tools did <em>less</em>.</p>")).toBe(
      "The best tools did less."
    );
  });

  it("decodes entities, including numeric and hex", () => {
    expect(allText("<p>Tom &amp; Jerry &#8212; caf&#xe9; &nbsp;time</p>")).toBe(
      "Tom & Jerry — café time"
    );
  });

  it("renders list items as their own bulleted paragraphs", () => {
    const paragraphs = emailBodyToParagraphs("<ul><li>First</li><li>Second</li></ul>");
    expect(paragraphs.map(textOf)).toEqual(["• First", "• Second"]);
  });

  it("flattens a layout table to prose, losing the table and keeping the text", () => {
    const paragraphs = emailBodyToParagraphs(
      '<table cellpadding="0"><tr><td><p>Cell one</p></td></tr><tr><td>Cell two</td></tr></table>'
    );
    expect(paragraphs.map(textOf)).toEqual(["Cell one", "Cell two"]);
  });

  it("reads a newsletter-shaped body as clean serif paragraphs", () => {
    const newsletter = `
      <html><head><style>.wrap{background:#fff;color:#111}</style></head>
      <body style="background:#ffffff">
        <table width="600"><tr><td class="wrap">
          <img src="https://track.example.com/pixel.gif?u=42" width="1" height="1">
          <h1>This week: quiet software, loud results</h1>
          <p>The best tools this week did <b>less</b>, not more.</p>
          <p>Read the full issue <a href="https://weeklyledger.com/issue-12">on the web</a>.</p>
        </td></tr></table>
      </body></html>`;

    const paragraphs = emailBodyToParagraphs(newsletter);
    expect(paragraphs.map(textOf)).toEqual([
      "This week: quiet software, loud results",
      "The best tools this week did less, not more.",
      "Read the full issue on the web.",
    ]);
    // no sender CSS, no tracking pixel, no colours leaked into the reading room
    expect(JSON.stringify(paragraphs)).not.toContain("background");
    expect(JSON.stringify(paragraphs)).not.toContain("track.example.com");
    expect(linksOf(newsletter)).toEqual([
      { text: "on the web", href: "https://weeklyledger.com/issue-12" },
    ]);
  });
});

describe("emailBodyToParagraphs — links are preserved", () => {
  it("preserves an inline link with its anchor text and href", () => {
    expect(linksOf('<p>See the <a href="https://example.com/deck">deck</a> now.</p>')).toEqual([
      { text: "deck", href: "https://example.com/deck" },
    ]);
  });

  it("keeps the link inline with the surrounding prose", () => {
    const paragraphs = emailBodyToParagraphs('<p>See the <a href="https://example.com">deck</a> now.</p>');
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0].segments.map((s) => s.kind)).toEqual(["text", "link", "text"]);
    expect(textOf(paragraphs[0])).toBe("See the deck now.");
  });

  it("preserves mailto links", () => {
    expect(linksOf('<a href="mailto:elena@northwind.co">Elena</a>')).toEqual([
      { text: "Elena", href: "mailto:elena@northwind.co" },
    ]);
  });

  it("preserves links written with single-quoted or unquoted hrefs", () => {
    expect(linksOf("<a href='https://example.com/a'>A</a>")[0].href).toBe("https://example.com/a");
    expect(linksOf("<a href=https://example.com/b>B</a>")[0].href).toBe("https://example.com/b");
  });

  it("flattens markup nested inside an anchor into the link text", () => {
    expect(linksOf('<a href="https://example.com"><span>Read </span><b>more</b></a>')).toEqual([
      { text: "Read more", href: "https://example.com" },
    ]);
  });

  it("does not double-link an anchor whose text is itself a URL", () => {
    const links = linksOf('<a href="https://example.com/x">https://example.com/x</a>');
    expect(links).toHaveLength(1);
    expect(links[0]).toEqual({ text: "https://example.com/x", href: "https://example.com/x" });
  });

  it("survives an unclosed anchor without swallowing the rest of the email", () => {
    const paragraphs = emailBodyToParagraphs('<p><a href="https://example.com">Link</p><p>After</p>');
    expect(paragraphs.map(textOf)).toEqual(["Link", "After"]);
    expect(linksOf('<p><a href="https://example.com">Link</p><p>After</p>')).toEqual([
      { text: "Link", href: "https://example.com" },
    ]);
  });
});

describe("emailBodyToParagraphs — images, styles and scripts are stripped", () => {
  it("drops images and tracking pixels entirely", () => {
    expect(allText('<p>Hi<img src="https://track.example.com/p.gif" width="1" height="1">there</p>')).toBe(
      "Hithere"
    );
    expect(JSON.stringify(emailBodyToParagraphs('<img src="x.gif">'))).not.toContain("x.gif");
  });

  it("drops <style> blocks and all sender CSS", () => {
    const paragraphs = emailBodyToParagraphs(
      "<style>body{background:#fff;color:#000}</style><p>Only this.</p>"
    );
    expect(paragraphs.map(textOf)).toEqual(["Only this."]);
  });

  it("drops <script> blocks and their contents", () => {
    const paragraphs = emailBodyToParagraphs(
      '<p>Before</p><script>window.alert("xss")</script><p>After</p>'
    );
    expect(paragraphs.map(textOf)).toEqual(["Before", "After"]);
    expect(JSON.stringify(paragraphs)).not.toContain("alert");
  });

  it("drops an unterminated <style> block instead of leaking raw CSS", () => {
    expect(JSON.stringify(emailBodyToParagraphs("<p>Hi</p><style>body{color:red}"))).not.toContain(
      "color:red"
    );
  });

  it("drops style/class/bgcolor attributes with the tags that carried them", () => {
    const serialized = JSON.stringify(
      emailBodyToParagraphs('<p style="color:#fff;background:#000" class="x" bgcolor="#fff">Hi</p>')
    );
    expect(serialized).not.toContain("color");
    expect(serialized).not.toContain("bgcolor");
    expect(serialized).toContain("Hi");
  });

  it("drops HTML comments, including conditional comments", () => {
    expect(allText("<p>A</p><!--[if mso]><p>Outlook only</p><![endif]--><p>B</p>")).toBe("A\n\nB");
  });
});

describe("safeHref — the XSS trust boundary", () => {
  it("allows http, https and mailto", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com");
    expect(safeHref("http://example.com")).toBe("http://example.com");
    expect(safeHref("mailto:a@b.co")).toBe("mailto:a@b.co");
  });

  it("rejects javascript:, data:, vbscript: and file:", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeHref("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(safeHref("vbscript:msgbox(1)")).toBeNull();
    expect(safeHref("file:///etc/passwd")).toBeNull();
  });

  it("rejects schemes obfuscated with control characters or entities", () => {
    expect(safeHref("java\tscript:alert(1)")).toBeNull();
    expect(safeHref("java\nscript:alert(1)")).toBeNull();
    expect(safeHref("java script:alert(1)")).toBeNull();
    expect(safeHref("&#106;avascript:alert(1)")).toBeNull();
    expect(safeHref(" javascript:alert(1)")).toBeNull();
  });

  it("rejects relative and anchor hrefs, which have no meaning in an email", () => {
    expect(safeHref("/settings")).toBeNull();
    expect(safeHref("#top")).toBeNull();
    expect(safeHref("")).toBeNull();
  });

  it("renders a dangerous anchor's text as prose and emits no link", () => {
    const body = '<p>Click <a href="javascript:alert(1)">here</a> now.</p>';
    expect(linksOf(body)).toEqual([]);
    expect(allText(body)).toBe("Click here now.");
  });

  it("never emits a javascript: href through the paragraph converter", () => {
    const hostile = `
      <p onclick="alert(1)">Hello</p>
      <a href="javascript:alert(1)">a</a>
      <a href="data:text/html,<script>alert(1)</script>">b</a>
      <img src="x" onerror="alert(1)">
      <script>alert(1)</script>`;
    const serialized = JSON.stringify(emailBodyToParagraphs(hostile));
    expect(serialized).not.toContain("javascript:");
    expect(serialized).not.toContain("alert");
    expect(serialized).not.toContain("onerror");
    expect(serialized).not.toContain("onclick");
  });
});

describe("decodeHtmlEntities", () => {
  it("leaves unknown entities verbatim rather than dropping text", () => {
    expect(decodeHtmlEntities("a &notarealentity; b")).toBe("a &notarealentity; b");
  });

  it("does not throw on an out-of-range numeric entity", () => {
    expect(() => decodeHtmlEntities("&#x110000;")).not.toThrow();
    expect(decodeHtmlEntities("&#x110000;")).toBe("&#x110000;");
  });
});

/* Regression: a real Anthropic receipt rendered as "subject, then a void".
   Senders pad the preheader with U+034F (and friends). Those characters are NOT
   whitespace, so `.trim()` and `\s` can't strip them and no blank check drops
   them — but they wrap across dozens of lines and eat vertical space, pushing
   the real receipt below the fold. The message looks empty when it isn't. */
describe("invisible preheader padding", () => {
  const PAD = "͏".repeat(200);

  it("drops a padding-only paragraph entirely", () => {
    const paras = emailBodyToParagraphs(`<p>Receipt</p><p>${PAD}</p><p>$48.13</p>`);
    const texts = paras.map((p) => p.segments.map((s) => ("text" in s ? s.text : "")).join(""));
    expect(texts).toEqual(["Receipt", "$48.13"]);
  });

  it("strips padding that is inline with real words", () => {
    const paras = emailBodyToParagraphs(`<p>Your receipt${PAD} $48.13</p>`);
    const text = paras[0].segments.map((s) => ("text" in s ? s.text : "")).join("");
    expect(text).not.toMatch(/͏/);
    expect(text).toBe("Your receipt $48.13");
  });

  it("strips the other zero-width padders too", () => {
    const chars = "­​‌‍‎‏⁠﻿";
    const paras = emailBodyToParagraphs(`<p>Paid${chars} July 14</p>`);
    const text = paras[0].segments.map((s) => ("text" in s ? s.text : "")).join("");
    expect(text).toBe("Paid July 14");
  });

  it("keeps the receipt's real content (tables are flattened, not dropped)", () => {
    const receipt = `<p>Your receipt</p>${PAD}<table><tr><td>Amount</td><td>$48.13</td></tr><tr><td>Paid</td><td>July 14, 2026</td></tr></table>`;
    const flat = emailBodyToParagraphs(receipt)
      .map((p) => p.segments.map((s) => ("text" in s ? s.text : "")).join(""))
      .join(" ");
    expect(flat).toContain("$48.13");
    expect(flat).toContain("July 14, 2026");
    expect(flat).not.toMatch(/͏/);
  });
});
