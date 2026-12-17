"use client";

import DOMPurify from "dompurify";
import { plainTextToHtml } from "./email-format";

/**
 * Tags a forwarded message may keep.
 *
 * Wider than the composer's own allowlist on purpose. A forward is not
 * something the sender wrote — it is somebody else's message being passed
 * along, and Gmail passes it along intact. Flattening a table or dropping an
 * image changes what the recipient is being shown.
 */
const FORWARD_ALLOWED_TAGS = [
  "a", "b", "blockquote", "br", "code", "div", "em", "h1", "h2", "h3", "h4",
  "h5", "h6", "hr", "i", "img", "li", "ol", "p", "pre", "small", "span",
  "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead",
  "tr", "u", "ul",
] as const;

/**
 * Attributes a forwarded message may keep, including the presentational ones
 * the reading pane strips. The reading pane strips them so senders cannot
 * restyle Motion; a forward is re-sent to somebody else's client, where the
 * original's own styling is exactly what should survive.
 */
const FORWARD_ALLOWED_ATTR = [
  "align", "alt", "bgcolor", "border", "cellpadding", "cellspacing", "color",
  "colspan", "dir", "face", "height", "href", "rowspan", "size", "src",
  "style", "target", "title", "valign", "width",
] as const;

const FORWARD_FORBIDDEN_ATTR = [
  "onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur",
  "onmouseenter", "onmouseleave", "onmousedown", "onmouseup", "onpointerdown",
  "onpointerup", "onwheel",
] as const;

export interface ForwardSource {
  from: string;
  date: string;
  subject: string;
  to: string;
  cc?: string;
  /** The original HTML body, as Gmail returned it. */
  html: string;
  /** Used only when the original carried no HTML part. */
  text?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Sanitize a forwarded body without flattening its structure. */
export function sanitizeForwardedHtml(html: string): string {
  if (typeof window === "undefined") return "";

  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [...FORWARD_ALLOWED_TAGS],
    ALLOWED_ATTR: [...FORWARD_ALLOWED_ATTR],
    FORBID_ATTR: [...FORWARD_FORBIDDEN_ATTR],
    ALLOW_DATA_ATTR: false,
    /* `cid:` references must survive. The original inline images are
       re-attached to the forward carrying their Content-IDs, and these
       references are the only thing joining the two back together. */
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  });
}

/**
 * Build the quoted block Gmail puts below a forward.
 *
 * Header values are escaped rather than trusted: they come from the sender,
 * so a subject line containing markup is content to display, not markup to
 * render.
 */
export function buildForwardQuote(source: ForwardSource): string {
  const body = source.html.trim()
    ? sanitizeForwardedHtml(source.html)
    : sanitizeForwardedHtml(plainTextToHtml(source.text ?? ""));

  const headers = [
    `From: ${escapeHtml(source.from)}`,
    `Date: ${escapeHtml(source.date)}`,
    `Subject: ${escapeHtml(source.subject)}`,
    `To: ${escapeHtml(source.to)}`,
    ...(source.cc?.trim() ? [`Cc: ${escapeHtml(source.cc)}`] : []),
  ].join("<br>");

  return [
    '<div class="gmail_quote">',
    "---------- Forwarded message ----------<br>",
    headers,
    "<br><br>",
    body,
    "</div>",
  ].join("");
}
