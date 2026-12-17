import { describe, it, expect } from "vitest";
import {
  escapeHtml,
  renderInlineMarkdown,
  markdownToHtml,
  CHAT_MARKDOWN_ALLOWED_TAGS,
  CHAT_MARKDOWN_ALLOWED_ATTR,
} from "@/lib/chat-markdown";

describe("escapeHtml", () => {
  it("escapes the three HTML-significant characters", () => {
    expect(escapeHtml("<script>a & b</script>")).toBe(
      "&lt;script&gt;a &amp; b&lt;/script&gt;"
    );
  });

  it("leaves plain text untouched", () => {
    expect(escapeHtml("Send Sarah the phase-2 proposal.")).toBe(
      "Send Sarah the phase-2 proposal."
    );
  });
});

describe("renderInlineMarkdown", () => {
  it("turns **bold** into <strong>", () => {
    expect(renderInlineMarkdown("Want me to **send it**?")).toBe(
      "Want me to <strong>send it</strong>?"
    );
  });

  it("turns `code` into <code>", () => {
    expect(renderInlineMarkdown("Run `npm test`")).toBe(
      "Run <code>npm test</code>"
    );
  });

  it("escapes HTML before applying markdown, so injected tags cannot survive", () => {
    expect(renderInlineMarkdown("<b>**hi**</b>")).toBe(
      "&lt;b&gt;<strong>hi</strong>&lt;/b&gt;"
    );
  });

  it("makes a cited Gmail source actionable without replacing the app", () => {
    expect(renderInlineMarkdown("[Original invitation](https://mail.google.com/mail/u/0/#all/abc123)"))
      .toContain('<a href="https://mail.google.com/mail/u/0/#all/abc123" target="_blank" rel="noopener noreferrer"');
  });

  it("does not turn code or unsafe destinations into links", () => {
    expect(renderInlineMarkdown("`[source](https://example.test)`")).toBe("<code>[source](https://example.test)</code>");
    for (const url of ["javascript:alert(1)", "data:text/html,hello", "//example.test", "https://user:secret@example.test"]) {
      expect(renderInlineMarkdown(`[source](${url})`)).not.toContain("<a ");
    }
  });

  it("escapes source labels and URL attributes", () => {
    const result = renderInlineMarkdown('[<img/src=x>](https://example.test/?q="hello"&a=1)');
    expect(result).toContain("&lt;img/src=x&gt;</a>");
    expect(result).toContain("&amp;a=1");
    expect(result).not.toContain('<img');
    expect(result).not.toContain('q="hello"');
  });
});

describe("markdownToHtml — paragraphs", () => {
  it("wraps a single line in <p>", () => {
    expect(markdownToHtml("Good morning, Arturo.")).toBe(
      "<p>Good morning, Arturo.</p>"
    );
  });

  it("joins consecutive non-blank lines into one paragraph, space-separated", () => {
    expect(markdownToHtml("Line one\nLine two")).toBe(
      "<p>Line one Line two</p>"
    );
  });

  it("splits on a blank line into separate paragraphs", () => {
    expect(markdownToHtml("First.\n\nSecond.")).toBe(
      "<p>First.</p><p>Second.</p>"
    );
  });

  it("renders inline markdown within a paragraph", () => {
    expect(markdownToHtml("The **proposal** is ready.")).toBe(
      "<p>The <strong>proposal</strong> is ready.</p>"
    );
  });
});

describe("markdownToHtml — lists", () => {
  it("renders a bullet list", () => {
    expect(markdownToHtml("- First\n- Second")).toBe(
      "<ul class=\"list-disc space-y-1 pl-4\"><li>First</li><li>Second</li></ul>"
    );
  });

  it("treats * the same as - for bullets", () => {
    expect(markdownToHtml("* Only item")).toBe(
      "<ul class=\"list-disc space-y-1 pl-4\"><li>Only item</li></ul>"
    );
  });

  it("renders an ordered list", () => {
    expect(markdownToHtml("1. First\n2. Second")).toBe(
      "<ol class=\"list-decimal space-y-1 pl-4\"><li>First</li><li>Second</li></ol>"
    );
  });

  it("does not merge a bullet list into the paragraph before it", () => {
    expect(markdownToHtml("Two things:\n- One\n- Two")).toBe(
      "<p>Two things:</p><ul class=\"list-disc space-y-1 pl-4\"><li>One</li><li>Two</li></ul>"
    );
  });
});

describe("markdownToHtml — standalone bold as a heading", () => {
  it("renders a line that is entirely **bold** as an h4, not a paragraph", () => {
    expect(markdownToHtml("**Next steps**")).toBe(
      "<h4 class=\"mt-1 mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-white/75\">Next steps</h4>"
    );
  });

  it("does not treat partially-bold lines as a heading", () => {
    expect(markdownToHtml("**Bold** then more text")).toBe(
      "<p><strong>Bold</strong> then more text</p>"
    );
  });
});

describe("markdownToHtml — block formatting", () => {
  it("renders ATX headings and horizontal rules as blocks", () => {
    const result = markdownToHtml("# Today's Focus\n\n## Do Now\n\n---");

    expect(result).toContain("<h3");
    expect(result).toContain("Today's Focus</h3>");
    expect(result).toContain("<h4");
    expect(result).toContain("Do Now</h4>");
    expect(result).toContain("<hr");
    expect(result).not.toContain("<p>#");
  });

  it("renders fenced JSON as a preformatted code block", () => {
    const md = [
      "# Calendar Slots",
      "",
      "```json",
      "[",
      '  {"date": "2026-07-22", "startTime": "10:00"}',
      "]",
      "```",
    ].join("\n");
    const result = markdownToHtml(md);

    expect(result).toContain("<pre");
    expect(result).toContain('<code class="whitespace-pre language-json">');
    expect(result).toContain("[\n  {\"date\": \"2026-07-22\", \"startTime\": \"10:00\"}\n]");
    expect(result).not.toContain("``");
  });

  it("escapes HTML inside fenced code instead of interpreting it", () => {
    const result = markdownToHtml("```html\n<script>alert(1)</script>\n```");

    expect(result).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(result).not.toContain("<script>");
  });
});

describe("markdownToHtml — tables", () => {
  it("renders a GFM-style table with a header and body rows", () => {
    const md = "| Task | Owner |\n| --- | --- |\n| Draft reply | KITT |\n| Review | Arturo |";
    const result = markdownToHtml(md);
    expect(result).toContain("<table");
    expect(result).toContain(
      "<th class=\"border-b border-white/10 px-2 py-1 font-semibold\">Task</th>"
    );
    expect(result).toContain(
      "<th class=\"border-b border-white/10 px-2 py-1 font-semibold\">Owner</th>"
    );
    expect(result).toContain(
      "<td class=\"border-b border-white/5 px-2 py-1 align-top\">Draft reply</td>"
    );
    expect(result).toContain(
      "<td class=\"border-b border-white/5 px-2 py-1 align-top\">Arturo</td>"
    );
  });

  it("stops collecting table rows once a line has no pipe", () => {
    const md = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nAfter the table.";
    const result = markdownToHtml(md);
    expect(result).toContain("<table");
    expect(result).toContain("<p>After the table.</p>");
  });
});

describe("markdownToHtml — round trip safety", () => {
  it("never throws on empty input and returns an empty string", () => {
    expect(markdownToHtml("")).toBe("");
  });

  it("never throws on whitespace-only input", () => {
    expect(markdownToHtml("   \n  \n")).toBe("");
  });

  it("normalises CRLF line endings the same as LF", () => {
    expect(markdownToHtml("First.\r\n\r\nSecond.")).toBe(
      markdownToHtml("First.\n\nSecond.")
    );
  });
});

describe("shared DOMPurify allow-list", () => {
  it("covers every tag markdownToHtml can emit", () => {
    const emitted = new Set([
      "p",
      "a",
      "strong",
      "em",
      "code",
      "ul",
      "ol",
      "li",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "div",
      "pre",
      "h3",
      "h4",
      "hr",
    ]);
    for (const tag of emitted) {
      expect(CHAT_MARKDOWN_ALLOWED_TAGS).toContain(tag);
    }
  });

  it("allows formatting and safe source-link attributes", () => {
    expect(CHAT_MARKDOWN_ALLOWED_ATTR).toEqual(["class", "href", "target", "rel"]);
  });
});
