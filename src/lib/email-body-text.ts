import { htmlToPlainText, trimSpacesBeforeLineBreaks } from "@/lib/email-format";

/**
 * Email bodies as the drafting model should read them.
 *
 * `extractBody` (google-gmail.ts) returns the text/html part first, because the
 * reading pane renders it. A prompt needs the opposite: an Outlook message can
 * carry thousands of characters of <style> and conditional comments ahead of a
 * three-line reply, and the drafter's context budget is counted in characters,
 * so the markup could crowd the actual message out of the prompt entirely.
 *
 * Server-safe on purpose (no DOMParser), unlike the reading pane's
 * `splitQuotedHistory` in email-quote.ts, which runs on sanitized DOM. Every
 * pattern here is linear: bodies come from arbitrary senders.
 */

export interface SplitEmailText {
  /** What the sender wrote in this message. */
  text: string;
  /** Quoted earlier messages, or null when none was confidently found. */
  quoted: string | null;
}

/** Known tags only, followed by what may follow a tag name: plain text is full
 * of "<sam@example.org>" and "<a.smith@example.org>" addresses. */
const HTML_TAG =
  /<\/?(?:html|head|body|div|p|br|span|table|tbody|tr|td|th|blockquote|font|b|strong|i|em|u|a|ul|ol|li|h[1-6]|img|hr|style|meta|o:p)(?=[\s/>])[^<>]*>/i;

const INVISIBLE_CHARACTERS = /[​-‍⁠﻿­͏]/g;

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  pound: "£",
  deg: "°",
  quot: '"',
  apos: "'",
  zwnj: "",
  zwj: "",
  shy: "",
};

/** &, <, > stay encoded until tags are stripped: decoding them first would turn
 * escaped text into markup. htmlToPlainText decodes only their named forms. */
const MARKUP_CODE_POINTS = new Set([38, 60, 62]);
const NUMERIC_MARKUP_ENTITY = /&#(?:38|60|62|x26|x3c|x3e);/gi;
const NUMERIC_MARKUP_TEXT: Record<string, string> = {
  "38": "&",
  "60": "<",
  "62": ">",
  x26: "&",
  x3c: "<",
  x3e: ">",
};

/** Outlook on the web marks where history STARTS; what follows is history even
 * though it lives in later sibling elements. */
const BOUNDARY_MARKERS = [
  /<div\b[^<>]*\bid=["']appendonsend["']/i,
  /<div\b[^<>]*\bid=["']divRplyFwdMsg["']/i,
];

/** Elements that hold the quote. Only a trailing one is history: text after it
 * is the sender answering inline. */
const CONTAINER_MARKERS = [
  /<(?:div|blockquote)\b[^<>]*\bclass=["'][^"'<>]*\bgmail_quote(?:_container)?\b/i,
  /<div\b[^<>]*\bclass=["'][^"'<>]*\byahoo_quoted\b/i,
  /<blockquote\b[^<>]*\btype=["']cite["']/i, // Apple Mail
];

/** "On Mon, Sep 14, 2026 at 9:02 AM Arturo Natella <…> wrote:" */
const WROTE_LINE = /^On\b.{0,300}\bwrote:\s*$/;
/** What separates an attribution from a sentence that happens to end in
 * "wrote:" — an address, a year, or a time of day. */
const ATTRIBUTION_DETAIL = /@|<|\b(?:19|20)\d{2}\b|\b\d{1,2}:\d{2}\b/;
const SENTENCE_END = /[.!?]["')\]]*$/;
const HEADER_FROM = /^From:\s+\S/;
const HEADER_SENT = /^(?:Sent|Date):\s+\S/;
const HEADER_SUBJECT = /^Subject:/;
const QUOTE_SEPARATOR =
  /^(?:-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}|_{10,}|Begin forwarded message:)$/i;
/** A forward is the substance of the email, not history to skim past. */
const FORWARD_SEPARATOR = /^(?:-{2,}\s*Forwarded message\s*-{2,}|Begin forwarded message:)$/i;

function looksLikeHtml(body: string): boolean {
  return HTML_TAG.test(body);
}

function decodeTextEntities(html: string): string {
  return html.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name.startsWith("#")) {
      const codePoint =
        name[1].toLowerCase() === "x"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      if (MARKUP_CODE_POINTS.has(codePoint) || codePoint > 0x10ffff) return match;
      return String.fromCodePoint(codePoint);
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? match;
  });
}

function normalizeText(text: string): string {
  return trimSpacesBeforeLineBreaks(
    text.replace(/\r\n?/g, "\n").replace(/ /g, " ").replace(INVISIBLE_CHARACTERS, "")
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function htmlToText(html: string): string {
  const withoutNoise = html
    // Outlook conditional comments, and the <!-- --> wrapped inside <style>.
    .replace(/<!--[\s\S]*?-->/g, "")
    // Adjacent cells would otherwise run together: "Design$12,000".
    .replace(/<\/t[dh]>/gi, " ");
  const text = htmlToPlainText(decodeTextEntities(withoutNoise)).replace(
    NUMERIC_MARKUP_ENTITY,
    (entity) => NUMERIC_MARKUP_TEXT[entity.slice(2, -1).toLowerCase()]
  );
  return normalizeText(text);
}

/** An HTML or plain-text email body as readable plain text. */
export function emailBodyToPlainText(body: string): string {
  if (!body.trim()) return "";
  return looksLikeHtml(body) ? htmlToText(body) : normalizeText(body);
}

/** Index just past the element that opens at `start`, found by counting nested
 * tags of the same name; the end of the input when it never closes. */
function elementEnd(html: string, start: number): number {
  const name = /^<([a-z]+)/i.exec(html.slice(start, start + 16))?.[1];
  if (!name) return html.length;
  const tags = new RegExp(`<(/?)${name}\\b[^<>]*>`, "gi");
  tags.lastIndex = start;
  let depth = 0;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return html.length;
}

function htmlQuoteStart(html: string): number {
  let start = -1;
  const consider = (index: number) => {
    if (index >= 0 && (start < 0 || index < start)) start = index;
  };
  for (const marker of BOUNDARY_MARKERS) consider(html.search(marker));
  for (const marker of CONTAINER_MARKERS) {
    const index = html.search(marker);
    if (index >= 0 && !htmlToText(html.slice(elementEnd(html, index)))) consider(index);
  }
  return start;
}

function startsWithForward(text: string): boolean {
  return FORWARD_SEPARATOR.test(text.split("\n", 1)[0].trim());
}

function isAttribution(text: string): boolean {
  return WROTE_LINE.test(text) && ATTRIBUTION_DETAIL.test(text);
}

function isHeaderBlock(lines: string[], index: number): boolean {
  if (!HEADER_FROM.test(lines[index].trim())) return false;
  const following = lines.slice(index + 1, index + 6).map((line) => line.trim());
  return (
    following.some((line) => HEADER_SENT.test(line)) &&
    following.some((line) => HEADER_SUBJECT.test(line))
  );
}

/** First line of a trailing run of "> " lines; inline quoting is left alone. */
function trailingQuoteStart(lines: string[]): number {
  let index = lines.length - 1;
  while (index >= 0 && !lines[index].trim()) index -= 1;
  if (index < 0 || !lines[index].trimStart().startsWith(">")) return -1;

  while (
    index > 0 &&
    (lines[index - 1].trimStart().startsWith(">") || !lines[index - 1].trim())
  ) {
    index -= 1;
  }
  while (index < lines.length && !lines[index].trim()) index += 1;
  return index;
}

function quoteBoundary(lines: string[]): number {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    const next = lines[index + 1]?.trim() ?? "";
    // Clients wrap a long attribution; a finished sentence is not one.
    const wrapped = next && !SENTENCE_END.test(line) ? `${line} ${next}` : "";
    if (isAttribution(line) || (wrapped && isAttribution(wrapped))) return index;

    if (isHeaderBlock(lines, index)) {
      let above = index - 1;
      while (above >= 0 && !lines[above].trim()) above -= 1;
      return above >= 0 && QUOTE_SEPARATOR.test(lines[above].trim()) ? above : index;
    }
  }
  return trailingQuoteStart(lines);
}

function splitPlainText(text: string): SplitEmailText {
  const lines = text.split("\n");
  const boundary = quoteBoundary(lines);
  if (boundary <= 0) return { text, quoted: null };

  const main = lines.slice(0, boundary).join("\n").trim();
  const quoted = lines.slice(boundary).join("\n").trim();
  // A split that empties the message would hide content instead of history,
  // and a forward is what the email is about.
  return main && quoted && !startsWithForward(quoted)
    ? { text: main, quoted }
    : { text, quoted: null };
}

/**
 * Separate what the sender just wrote from the earlier messages quoted below
 * it, so the drafter answers the new message rather than a settled one. When
 * in doubt it does not split: anything filed as history is presented to the
 * model as context not to answer.
 */
export function splitQuotedEmailText(body: string): SplitEmailText {
  if (looksLikeHtml(body)) {
    const start = htmlQuoteStart(body);
    if (start > 0) {
      const text = htmlToText(body.slice(0, start));
      const quoted = htmlToText(body.slice(start));
      if (text && quoted && !startsWithForward(quoted)) return { text, quoted };
    }
  }
  return splitPlainText(emailBodyToPlainText(body));
}
