"use client";

/**
 * Trailing-quote detection for the reading pane.
 *
 * Gmail collapses the "On … wrote:" pyramid behind a ⋯ toggle; without that,
 * the newest message in a 44-mail thread renders the whole conversation quoted
 * beneath it and reading becomes scrolling. This splits an ALREADY-SANITIZED
 * body into the new content and its quoted history. It runs on DOMPurify
 * output (see email-html.ts), so both halves are safe to re-render — the split
 * only removes nodes, never invents markup.
 *
 * Client-only by nature (DOMParser); anywhere else it degrades to "no split",
 * which is the pre-existing render-everything behavior.
 */

export interface SplitQuotedResult {
  /** The message's own content, with the quoted history removed. */
  main: string;
  /** The quoted history, or null when none was confidently found. */
  quoted: string | null;
}

/** Quote containers the major senders actually emit. */
const QUOTE_CONTAINER_SELECTOR = [
  "div.gmail_quote_container",
  "div.gmail_quote",
  "div#divRplyFwdMsg", // Outlook's "From: … Sent: …" header block
  "div#appendonsend",
  "div.yahoo_quoted",
  "blockquote",
].join(", ");

/** "On Thu, Aug 20, 2026 at 5:42 PM Arturo Natella wrote:" as its own block. */
const WROTE_LINE = /^On\b[\s\S]{0,200}\bwrote:\s*$/;

function hasVisibleContent(node: Node | null): boolean {
  for (let current = node; current; current = current.nextSibling) {
    if (current.nodeType === Node.TEXT_NODE) {
      if (current.textContent?.trim()) return true;
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      const element = current as Element;
      if (element.textContent?.trim() || element.querySelector("img")) return true;
    }
  }
  return false;
}

/** True when nothing readable follows `element` at any ancestor level. */
function isTrailing(element: Element, root: Element): boolean {
  let current: Element | null = element;
  while (current && current !== root) {
    if (hasVisibleContent(current.nextSibling)) return false;
    current = current.parentElement;
  }
  return true;
}

/**
 * Remove and return, in document order: `marker`, everything after it at its
 * own level, and every ancestor's trailing siblings up to (excluding) `body`.
 */
function pullTrailing(marker: Element, body: HTMLElement): Node[] {
  const out: Node[] = [];

  for (let node: Node | null = marker; node; node = node.nextSibling) {
    out.push(node);
  }
  for (
    let parent = marker.parentElement;
    parent && parent !== body;
    parent = parent.parentElement
  ) {
    for (let node = parent.nextSibling; node; node = node.nextSibling) {
      out.push(node);
    }
  }

  for (const node of out) node.parentNode?.removeChild(node);
  return out;
}

export function splitQuotedHistory(html: string): SplitQuotedResult {
  const none: SplitQuotedResult = { main: html, quoted: null };
  if (!html.trim() || typeof DOMParser === "undefined") return none;

  let body: HTMLElement;
  try {
    body = new DOMParser().parseFromString(html, "text/html").body;
  } catch {
    return none;
  }

  let start: Element | null = null;
  for (const candidate of Array.from(
    body.querySelectorAll(QUOTE_CONTAINER_SELECTOR)
  )) {
    // Outlook's header div marks where the quote STARTS: what follows it is
    // history even though it lives in later sibling nodes.
    const isBoundaryMarker =
      candidate.id === "divRplyFwdMsg" || candidate.id === "appendonsend";
    if (isBoundaryMarker || isTrailing(candidate, body)) {
      start = candidate;
      break;
    }
  }

  if (!start) {
    // Plain-text mail arrives as paragraphs; a lone "On … wrote:" block marks
    // the boundary there.
    for (const paragraph of Array.from(body.querySelectorAll("p, div"))) {
      const text = paragraph.textContent?.trim() ?? "";
      if (text && WROTE_LINE.test(text)) {
        start = paragraph;
        break;
      }
    }
  }

  if (!start) return none;

  const container = body.ownerDocument.createElement("div");
  for (const node of pullTrailing(start, body)) container.appendChild(node);

  const main = body.innerHTML.trim();
  const quoted = container.innerHTML.trim();
  // A split that empties the message hides content instead of history — a
  // body that IS one big quote (pure forward) stays whole.
  if (!quoted || !main) return none;

  return { main, quoted };
}
