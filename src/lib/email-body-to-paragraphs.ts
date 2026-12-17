/**
 * Converts an email body — sender HTML *or* plain text — into an ordered list of
 * paragraphs built from plain-text and link segments.
 *
 * The Ledger design renders every email (newsletters included) as Newsreader
 * serif paragraphs on obsidian. There is no HTML rendering: no iframe, no
 * sender CSS, no images, no tables, no white background. This module is what
 * makes that possible without throwing away the content.
 *
 * Security posture — why this is XSS-safe by construction:
 * we never emit an HTML *string*. We emit a typed tree of text + link segments
 * that React renders as text nodes and `<a>` elements, so React's own escaping
 * is the last mile. There is no `dangerouslySetInnerHTML` anywhere downstream.
 * The only attacker-controlled value that reaches a DOM attribute is a link
 * `href`, and that is passed through a scheme allowlist (`safeHref`) which
 * rejects `javascript:`, `data:`, `vbscript:` and friends — including obfuscated
 * forms that hide control characters inside the scheme.
 *
 * Deliberately DOM-free (no DOMPurify, no DOMParser): it runs identically in the
 * browser and in the node-env test runner, and it is the reason these rules can
 * be unit-tested at all. `sanitizeEmailHtmlForDisplay` (email-html.ts) is the
 * DOM/DOMPurify path and is still used for print, where real HTML *is* wanted.
 */

export type EmailBodySegment =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string }
  /** A soft line break inside a paragraph (a `<br>`, or a lone newline in plain text). */
  | { kind: "break" };

export interface EmailBodyParagraph {
  segments: EmailBodySegment[];
}

/** Elements whose *content* is markup/metadata, never prose — dropped wholesale. */
const DROPPED_CONTENT_ELEMENTS = "script|style|head|title|noscript|template|svg|math";

/** Void/embedded elements that carry no prose — the tag is dropped, nothing is emitted.
 * `img` covers tracking pixels; the rest are chrome that has no place in a reading room. */
const DROPPED_EMPTY_ELEMENTS = new Set([
  "img",
  "image",
  "picture",
  "source",
  "iframe",
  "frame",
  "object",
  "embed",
  "video",
  "audio",
  "canvas",
  "map",
  "area",
  "input",
  "button",
  "select",
  "option",
  "textarea",
  "form",
  "label",
  "link",
  "meta",
  "base",
  "col",
  "colgroup",
]);

/** Elements that start/end a block of prose — each becomes a paragraph boundary. */
const BLOCK_ELEMENTS = new Set([
  "p",
  "div",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "main",
  "nav",
  "blockquote",
  "pre",
  "address",
  "figure",
  "figcaption",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "caption",
  "hr",
  "fieldset",
  "legend",
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "",
  zwj: "",
  zwnj: "",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  dagger: "†",
  laquo: "«",
  raquo: "»",
  times: "×",
  divide: "÷",
  plusmn: "±",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  larr: "←",
  rarr: "→",
  harr: "↔",
  darr: "↓",
  uarr: "↑",
};

/** Decodes named + numeric (decimal and hex) HTML entities. Unknown entities are
 * left verbatim rather than silently swallowed — losing text is worse than an
 * unrendered `&foo;`. */
export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, body: string) => {
    const token = body.toLowerCase();

    if (token.startsWith("#x")) {
      const code = Number.parseInt(token.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? safeFromCodePoint(code, match) : match;
    }
    if (token.startsWith("#")) {
      const code = Number.parseInt(token.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? safeFromCodePoint(code, match) : match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, token)
      ? NAMED_ENTITIES[token]
      : match;
  });
}

function safeFromCodePoint(code: number, fallback: string): string {
  // Guard the RangeError that String.fromCodePoint throws on out-of-range values —
  // a malformed entity must not blow up rendering the whole email.
  if (code > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

/**
 * The single trust boundary for attacker-controlled URLs.
 *
 * Strips every C0 control character and whitespace *before* testing the scheme,
 * which defeats the classic `java&#9;script:` / `java\nscript:` smuggling trick
 * (browsers ignore those characters when resolving a URL, so a naive
 * `startsWith("javascript:")` check would miss it).
 *
 * Returns null for anything that is not plainly http/https/mailto — including
 * relative URLs, which are meaningless in an email with no base document.
 * Callers render the anchor's text as plain prose when this returns null, so an
 * unsafe href costs the user the link, never the words.
 */
export function safeHref(rawHref: string): string | null {
  const decoded = decodeHtmlEntities(rawHref);
  // Strip C0 controls, space, NBSP and the zero-width/BOM characters that browsers
  // ignore when resolving a URL — so "java\tscript:", "java&#10;script:" and
  // zero-width-injected variants cannot slip past the scheme test below.
  const collapsed = decoded.replace(/[\u0000-\u0020\u00a0\u200b-\u200d\ufeff]/g, "");
  if (!collapsed) return null;
  if (!/^(https?:|mailto:)/i.test(collapsed)) return null;
  return collapsed;
}

const AUTOLINK_PATTERN =
  /(https?:\/\/[^\s<>()[\]{}"']+|www\.[^\s<>()[\]{}"']+|[^\s<>()[\]{}"',;:]+@[^\s<>()[\]{}"',;:]+\.[a-z]{2,})/gi;

/** Trailing punctuation that is almost certainly sentence punctuation, not part of the URL. */
function trimUrlPunctuation(value: string): { url: string; trailing: string } {
  const match = value.match(/[.,;:!?)\]}>'"]+$/);
  if (!match) return { url: value, trailing: "" };
  return { url: value.slice(0, value.length - match[0].length), trailing: match[0] };
}

/** Turns bare URLs / email addresses inside a plain-text run into real link segments,
 * so a plain-text email does not lose its links. Only ever applied to *text* runs —
 * an anchor's own text is already a link segment, so this cannot double-link. */
function autolink(text: string): EmailBodySegment[] {
  const segments: EmailBodySegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(AUTOLINK_PATTERN)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const { url, trailing } = trimUrlPunctuation(raw);
    if (!url) continue;

    const href = url.includes("@") && !/^https?:\/\//i.test(url)
      ? safeHref(`mailto:${url}`)
      : safeHref(/^www\./i.test(url) ? `https://${url}` : url);

    if (!href) continue;

    if (index > lastIndex) {
      segments.push({ kind: "text", text: text.slice(lastIndex, index) });
    }
    segments.push({ kind: "link", text: url, href });
    if (trailing) segments.push({ kind: "text", text: trailing });
    lastIndex = index + raw.length;
  }

  if (lastIndex < text.length) {
    segments.push({ kind: "text", text: text.slice(lastIndex) });
  }
  return segments.length > 0 ? segments : [{ kind: "text", text }];
}

/**
 * Characters that render as nothing but are NOT whitespace — so `.trim()` and
 * `\s` cannot remove them, and a run of them survives every blank check while
 * still wrapping across dozens of lines and eating vertical space.
 *
 * Senders stuff these after the preheader to pad it (Anthropic's receipts use
 * hundreds of U+034F). Left in, they render as a huge empty gap that pushes the
 * real message below the fold — the message looks empty when it isn't.
 */
const INVISIBLE_CHARS =
  /[\u00ad\u034f\u200b\u200c\u200d\u200e\u200f\u2060\u2061\u2062\u2063\u2064\ufeff]/g;

/** Accumulates segments into paragraphs, normalizing whitespace as it goes. */
class ParagraphBuilder {
  private readonly paragraphs: EmailBodyParagraph[] = [];
  private current: EmailBodySegment[] = [];

  /** Text that belongs to the flow. `\n\n+` splits paragraphs; a lone `\n` is a soft break. */
  pushText(raw: string, { autolinkText = true }: { autolinkText?: boolean } = {}): void {
    // Drop invisible padding first: it is not whitespace, so nothing downstream
    // would remove it, and a padding-only paragraph would survive to render as a
    // tall blank block.
    const visible = raw.replace(INVISIBLE_CHARS, "");
    // Collapse horizontal whitespace runs but keep newlines — they carry structure.
    const normalized = visible.replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ");
    const blocks = normalized.split(/\n{2,}/);

    blocks.forEach((block, blockIndex) => {
      if (blockIndex > 0) this.breakParagraph();

      block.split("\n").forEach((line, lineIndex) => {
        if (lineIndex > 0) this.pushBreak();
        if (!line) return;
        const segments = autolinkText ? autolink(line) : [{ kind: "text" as const, text: line }];
        for (const segment of segments) this.pushSegment(segment);
      });
    });
  }

  pushLink(text: string, href: string): void {
    const label = text.replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ").trim();
    if (!label) return;
    this.pushSegment({ kind: "link", text: label, href });
  }

  pushBreak(): void {
    // A break is only meaningful between content — never leading.
    if (this.current.length === 0) return;
    this.pushSegment({ kind: "break" });
  }

  breakParagraph(): void {
    const trimmed = trimSegments(this.current);
    if (trimmed.length > 0) this.paragraphs.push({ segments: trimmed });
    this.current = [];
  }

  finish(): EmailBodyParagraph[] {
    this.breakParagraph();
    return this.paragraphs;
  }

  private pushSegment(segment: EmailBodySegment): void {
    const previous = this.current[this.current.length - 1];

    // Merge adjacent text so consumers get one clean run per stretch of prose.
    if (segment.kind === "text" && previous?.kind === "text") {
      const merged = previous.text + segment.text;
      // Collapse a space that lands across a merge boundary.
      this.current[this.current.length - 1] = {
        kind: "text",
        text: merged.replace(/[^\S\n]{2,}/g, " "),
      };
      return;
    }
    // Never emit two breaks in a row — that is a paragraph, and paragraphs are
    // made by breakParagraph(), not by stacking <br>.
    if (segment.kind === "break" && previous?.kind === "break") return;

    this.current.push(segment);
  }
}

/** Drops leading/trailing breaks and edge whitespace from a finished paragraph. */
function trimSegments(segments: EmailBodySegment[]): EmailBodySegment[] {
  const working = [...segments];

  while (working.length > 0 && isBlankEdge(working[0])) working.shift();
  while (working.length > 0 && isBlankEdge(working[working.length - 1])) working.pop();

  if (working.length === 0) return working;

  const first = working[0];
  if (first.kind === "text") {
    working[0] = { kind: "text", text: first.text.replace(/^[^\S\n]+/, "") };
  }
  const lastIndex = working.length - 1;
  const last = working[lastIndex];
  if (last.kind === "text") {
    working[lastIndex] = { kind: "text", text: last.text.replace(/[^\S\n]+$/, "") };
  }

  return working.filter((segment) => segment.kind !== "text" || segment.text.length > 0);
}

function isBlankEdge(segment: EmailBodySegment): boolean {
  if (segment.kind === "break") return true;
  if (segment.kind === "text") return segment.text.trim().length === 0;
  return false;
}

/** True when the value carries real HTML tags (as opposed to prose that merely
 * contains a stray `<`). Mirrors `normalizeEmailDisplaySource` in email-html.ts. */
function looksLikeHtml(value: string): boolean {
  return /<\/?[a-zA-Z][^>]*>/.test(value);
}

function parseHtmlBody(html: string): EmailBodyParagraph[] {
  const stripped = html
    // Comments (including conditional comments, which hide markup from us otherwise).
    .replace(/<!--[\s\S]*?-->/g, "")
    // Elements whose content is never prose. Also catches an unterminated <style>/<script>
    // running to EOF, which would otherwise leak raw CSS/JS into the reading room.
    .replace(new RegExp(`<(${DROPPED_CONTENT_ELEMENTS})\\b[^>]*>[\\s\\S]*?(?:</\\1\\s*>|$)`, "gi"), "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<![^>]*>/g, "");

  const builder = new ParagraphBuilder();
  const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;

  // Link state. Anchors do not nest in practice, but a stray unclosed <a> must not
  // swallow the rest of the email, so closing any block also closes the link.
  let linkHref: string | null = null;
  let linkText = "";
  let linkOpen = false;

  const closeLink = () => {
    if (!linkOpen) return;
    const label = linkText.replace(/\s+/g, " ").trim();
    if (label) {
      // An unsafe/relative href costs the link, never the words.
      if (linkHref) builder.pushLink(label, linkHref);
      else builder.pushText(label, { autolinkText: false });
    }
    linkOpen = false;
    linkHref = null;
    linkText = "";
  };

  const emitText = (raw: string) => {
    if (!raw) return;
    const text = decodeHtmlEntities(raw);
    if (!text) return;
    if (linkOpen) {
      linkText += text;
      return;
    }
    builder.pushText(text);
  };

  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(stripped)) !== null) {
    emitText(stripped.slice(cursor, match.index));
    cursor = tagPattern.lastIndex;

    const isClosing = match[1] === "/";
    const tag = match[2].toLowerCase();
    const attrs = match[3] ?? "";

    if (DROPPED_EMPTY_ELEMENTS.has(tag)) continue;

    if (tag === "br") {
      if (linkOpen) linkText += " ";
      else builder.pushBreak();
      continue;
    }

    if (tag === "a") {
      if (isClosing) {
        closeLink();
      } else {
        closeLink(); // an unclosed previous anchor
        const hrefMatch = attrs.match(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
        const rawHref = hrefMatch ? (hrefMatch[2] ?? hrefMatch[3] ?? hrefMatch[4] ?? "") : "";
        linkHref = rawHref ? safeHref(rawHref) : null;
        linkText = "";
        linkOpen = true;
      }
      continue;
    }

    if (BLOCK_ELEMENTS.has(tag)) {
      closeLink();
      builder.breakParagraph();
      // A list item reads as a list even without bullets once it is its own paragraph;
      // the marker keeps it unambiguous when several items sit next to each other.
      if (!isClosing && tag === "li") builder.pushText("• ", { autolinkText: false });
      continue;
    }

    // Everything else (span, strong, em, b, i, u, code, font, small, sup, sub, …)
    // is inline decoration: drop the tag, keep the words.
  }

  emitText(stripped.slice(cursor));
  closeLink();

  return builder.finish();
}

function parsePlainTextBody(text: string): EmailBodyParagraph[] {
  const builder = new ParagraphBuilder();
  builder.pushText(text);
  return builder.finish();
}

/**
 * Converts an email body into paragraphs for the serif reading room.
 *
 * Strips images, tracking pixels, styles, scripts, tables and every scrap of
 * sender CSS; preserves the prose and its inline links. Returns `[]` for an
 * empty body so callers can render an explicit empty state rather than a blank
 * void (nothing fails silently).
 */
export function emailBodyToParagraphs(body: string | null | undefined): EmailBodyParagraph[] {
  if (!body || !body.trim()) return [];
  return looksLikeHtml(body) ? parseHtmlBody(body) : parsePlainTextBody(body);
}
