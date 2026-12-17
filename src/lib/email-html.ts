"use client";

import DOMPurify from "dompurify";
import { plainTextToHtml } from "./email-format";
import { normalizeCidReference } from "./gmail-message-parts";
import {
  parseRemoteImageUrl,
  remoteImageProxyPath,
} from "./remote-image-url";

const EMAIL_EVENT_ATTRIBUTES = [
  "onerror",
  "onload",
  "onclick",
  "onmouseover",
  "onfocus",
  "onblur",
  "onmouseenter",
  "onmouseleave",
  "onmousedown",
  "onmouseup",
  "onpointerdown",
  "onpointerup",
  "onwheel",
] as const;

const EMAIL_PRESENTATION_ATTRIBUTES = [
  "background",
  "bgcolor",
  "color",
  "text",
  "class",
  "id",
  "style",
] as const;

const DISPLAY_ALLOWED_TAGS = [
  "a",
  "article",
  "b",
  "blockquote",
  "br",
  "code",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "section",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
] as const;

const COMPOSER_ALLOWED_TAGS = [
  "a",
  "b",
  "blockquote",
  "br",
  "div",
  "em",
  "i",
  "li",
  "ol",
  "p",
  "span",
  "strong",
  "u",
  "ul",
] as const;

const COMPOSER_ALLOWED_ATTR = ["href", "start", "type", "value"] as const;

const DISPLAY_ALLOWED_ATTR = [
  "align",
  "alt",
  "background",
  "bgcolor",
  "border",
  "cellpadding",
  "cellspacing",
  "charset",
  "class",
  "colspan",
  "color",
  "content",
  "dir",
  "face",
  "height",
  "href",
  "id",
  "lang",
  "media",
  "name",
  "rel",
  "role",
  "rowspan",
  "src",
  "style",
  "target",
  "title",
  "type",
  "valign",
  "width",
] as const;

const DISPLAY_LAYOUT_ATTRIBUTES = [
  "align",
  "border",
  "cellpadding",
  "cellspacing",
  "height",
  "width",
] as const;

export interface EmailDisplayAttachment {
  attachmentId: string;
  mimeType: string;
  contentId?: string;
}

export interface EmailDisplayOptions {
  messageId: string;
  attachments: EmailDisplayAttachment[];
}

function stripCommonEmailAttributes(element: HTMLElement | HTMLBodyElement): void {
  EMAIL_PRESENTATION_ATTRIBUTES.forEach((attribute) => {
    element.removeAttribute(attribute);
  });

  DISPLAY_LAYOUT_ATTRIBUTES.forEach((attribute) => {
    element.removeAttribute(attribute);
  });
}

function normalizeLinks(doc: Document, openInNewTab: boolean): void {
  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    anchor.setAttribute("rel", "noopener noreferrer nofollow");
    if (openInNewTab) {
      anchor.setAttribute("target", "_blank");
    } else {
      anchor.removeAttribute("target");
    }
  });
}

/**
 * Rich clipboard HTML from Google Docs, Word, and similar editors frequently
 * expresses bold/italic/underline as inline CSS on a span instead of semantic
 * tags. Convert only those formatting declarations before stripping all
 * pasted CSS, so the composer keeps the formatting without accepting arbitrary
 * sender styles.
 */
function preserveSemanticInlineFormatting(doc: Document): void {
  doc.body.querySelectorAll<HTMLElement>("[style]").forEach((element) => {
    const wrappers: Array<"strong" | "em" | "u"> = [];
    const fontWeight = element.style.fontWeight.trim().toLowerCase();
    const numericFontWeight = Number.parseInt(fontWeight, 10);

    if (
      fontWeight === "bold" ||
      fontWeight === "bolder" ||
      (Number.isFinite(numericFontWeight) && numericFontWeight >= 600)
    ) {
      wrappers.push("strong");
    }

    if (element.style.fontStyle.trim().toLowerCase() === "italic") {
      wrappers.push("em");
    }

    const textDecoration = [
      element.style.textDecoration,
      element.style.textDecorationLine,
    ]
      .join(" ")
      .toLowerCase();
    if (/\bunderline\b/.test(textDecoration)) {
      wrappers.push("u");
    }

    for (const tagName of wrappers) {
      if (element.tagName.toLowerCase() === tagName) continue;

      const wrapper = doc.createElement(tagName);
      while (element.firstChild) {
        wrapper.appendChild(element.firstChild);
      }
      element.appendChild(wrapper);
    }
  });
}

function normalizeEmailDisplaySource(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return /<\/?[a-z][\s\S]*>/i.test(trimmed) ? value : plainTextToHtml(value);
}

function resolveInlineImages(doc: Document, options: EmailDisplayOptions | undefined): void {
  if (!options) return;

  /* Shares `normalizeCidReference` with the attachment classifier on purpose:
     if the two ever disagreed, an image drawn in the body would also be listed
     as a download, or worse, a file would be hidden as a phantom inline. */
  const attachmentsByCid = new Map(
    options.attachments.flatMap((attachment) => {
      const contentId = attachment.contentId?.trim();
      return contentId
        ? [[normalizeCidReference(contentId).toLowerCase(), attachment] as const]
        : [];
    })
  );

  doc.querySelectorAll<HTMLImageElement>('img[src^="cid:" i]').forEach((image) => {
    const source = image.getAttribute("src") ?? "";
    const attachment = attachmentsByCid.get(
      normalizeCidReference(source.slice(4)).toLowerCase()
    );
    if (!attachment) return;

    image.setAttribute(
      "src",
      `/api/email/${encodeURIComponent(options.messageId)}/attachments/${encodeURIComponent(attachment.attachmentId)}?inline=1&mimeType=${encodeURIComponent(attachment.mimeType)}`
    );
  });
}

/**
 * Point every external image at Motion rather than at the sender.
 *
 * Loading a sender's image directly tells them the reader's IP address and
 * the moment the message was opened — which is the entire purpose of a
 * tracking pixel. Fetching through Motion means they learn about Motion.
 *
 * Runs after inline `cid:` images have been resolved, so those already point
 * at the attachment endpoint and are left alone.
 */
function proxyRemoteImages(doc: Document): void {
  doc.querySelectorAll<HTMLImageElement>("img[src]").forEach((image) => {
    const source = image.getAttribute("src") ?? "";
    if (!/^https?:/i.test(source)) return;

    if (!parseRemoteImageUrl(source)) {
      image.removeAttribute("src");
      return;
    }

    image.setAttribute("src", remoteImageProxyPath(source));
    /* The sender must not learn which message was open from a Referer either. */
    image.setAttribute("referrerpolicy", "no-referrer");
    image.setAttribute("loading", "lazy");
  });
}

/** Sanitized sender HTML for the in-app reading view and print / Save-PDF output. */
export function sanitizeEmailHtmlForDisplay(
  html: string,
  options?: EmailDisplayOptions
): string {
  if (typeof window === "undefined") return "";

  const sanitized = DOMPurify.sanitize(normalizeEmailDisplaySource(html), {
    ALLOWED_TAGS: [...DISPLAY_ALLOWED_TAGS],
    ALLOWED_ATTR: [...DISPLAY_ALLOWED_ATTR],
    FORBID_ATTR: [...EMAIL_EVENT_ATTRIBUTES],
    ALLOW_DATA_ATTR: false,
  });

  const parsed = new window.DOMParser().parseFromString(sanitized, "text/html");

  parsed.body.querySelectorAll<HTMLElement>("*").forEach((element) => {
    stripCommonEmailAttributes(element);
  });

  stripCommonEmailAttributes(parsed.body);
  resolveInlineImages(parsed, options);
  proxyRemoteImages(parsed);
  normalizeLinks(parsed, true);
  return parsed.body.innerHTML;
}

/**
 * A saved draft, made safe to place in a live editor. Unlike paste cleanup it
 * keeps the draft as it was — structure, styling, links, images and the data
 * attributes Motion marks meeting-time offers with — and drops only what
 * could run: scripts, event handlers and script URLs.
 */
export function sanitizeDraftWritingForEditor(html: string): string {
  if (typeof window === "undefined") return "";
  return DOMPurify.sanitize(html, { FORBID_ATTR: [...EMAIL_EVENT_ATTRIBUTES] });
}

export function sanitizeEmailHtmlForComposer(html: string): string {
  if (typeof window === "undefined") return "";

  const source = new window.DOMParser().parseFromString(html, "text/html");
  preserveSemanticInlineFormatting(source);

  const sanitized = DOMPurify.sanitize(source.body.innerHTML, {
    ALLOWED_TAGS: [...COMPOSER_ALLOWED_TAGS],
    ALLOWED_ATTR: [...COMPOSER_ALLOWED_ATTR],
    ALLOW_DATA_ATTR: false,
    FORBID_ATTR: [...EMAIL_EVENT_ATTRIBUTES],
  });

  const parsed = new window.DOMParser().parseFromString(sanitized, "text/html");

  parsed.body.querySelectorAll<HTMLElement>("*").forEach((element) => {
    stripCommonEmailAttributes(element);
    element.removeAttribute("style");
  });

  stripCommonEmailAttributes(parsed.body);
  parsed.body.removeAttribute("style");
  normalizeLinks(parsed, false);

  return parsed.body.innerHTML.trim();
}
