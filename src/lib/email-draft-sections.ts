import { escapeHtml, plainTextToHtml } from "./email-format";

/** Keep quoted history, signatures and calendar offers out of writing requests. */
export function splitEmailDraft(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  const offers = Array.from(root.querySelectorAll("[data-motion-hold]"));
  const offersHtml = offers.map((offer) => offer.outerHTML).join("");
  offers.forEach((offer) => offer.remove());
  const nodes = Array.from(root.childNodes);
  const footerIndex = nodes.findIndex((node) => {
    const text = node.textContent?.trim() ?? "";
    return /^--(?:\s|$)/.test(text) || /^On .+wrote:/.test(text) ||
      /^(?:.+@.+) wrote:/.test(text) ||
      (node instanceof Element && node.matches(".gmail_quote, blockquote, [data-motion-signature]"));
  });
  const serialize = (items: ChildNode[]) => items.map((node) => node instanceof Element ? node.outerHTML : escapeHtml(node.textContent ?? "")).join("");
  return {
    body: serialize(footerIndex < 0 ? nodes : nodes.slice(0, footerIndex)),
    offers: offersHtml,
    footer: footerIndex < 0 ? "" : serialize(nodes.slice(footerIndex)),
  };
}

export function replaceEmailWriting(original: string, text: string): string {
  const { offers, footer } = splitEmailDraft(original);
  return plainTextToHtml(text) + offers + footer;
}

function serializeNode(node: ChildNode): string {
  return node instanceof Element ? node.outerHTML : escapeHtml(node.textContent ?? "");
}

/** Drop the blank lines left between the writing and whatever followed it,
 * returning them so a caller that must lose nothing can put them back. */
function trimTrailingBlankNodes(content: HTMLElement): string {
  let removed = "";
  while (content.lastChild && !content.lastChild.textContent?.trim() &&
    !(content.lastChild instanceof Element && content.lastChild.querySelector("img, table, hr"))) {
    removed = serializeNode(content.lastChild) + removed;
    content.lastChild.remove();
  }
  return removed;
}

/** `after` is writing that follows the offer; only the offer carries the hold mark. */
export function insertEmailHoldOffer(original: string, text: string, holdId: string, after = ""): string {
  const { body, offers, footer } = splitEmailDraft(original);
  const content = document.createElement("div");
  content.innerHTML = body;
  trimTrailingBlankNodes(content);
  return `${content.innerHTML}${offers}<div data-motion-hold="${escapeHtml(holdId)}">${plainTextToHtml(text)}</div>${after.trim() ? plainTextToHtml(after) : ""}${footer}`;
}

/* Blocks Gmail, Motion and most mail clients open quoted history or a
   signature with — wherever they sit, since Gmail's mobile apps nest the quote
   inside the writing's own block. */
const QUOTE_BLOCKS = ".gmail_quote, blockquote, [data-motion-signature]";

/** Mail parsed where none of it can run or load. A draft's quoted history is
 * other people's mail: given to an element of the live page — attached to it
 * or not — its markup runs and its images load the moment it is assigned. */
function inertElement(html: string): HTMLElement {
  const root = document.implementation.createHTMLDocument("").createElement("div");
  root.innerHTML = html;
  return root;
}

/**
 * Splits a saved reply draft into the user's writing and everything from its
 * signature or quoted history on, losing nothing: `writing + tail` is the
 * draft. The reply card shows the writing and sends the tail back unchanged.
 */
export function splitDraftAtQuote(html: string): { writing: string; tail: string } {
  const root = inertElement(html);
  const inert = root.ownerDocument;
  let start: Node | null = null;
  for (const node of Array.from(root.childNodes)) {
    // Looked for inside the block first: Gmail's mobile writing block holds
    // the quote, and its text would otherwise read as one long quote header.
    start = node instanceof Element
      ? node.matches(QUOTE_BLOCKS) ? node : node.querySelector(QUOTE_BLOCKS)
      : null;
    if (!start) {
      const text = node.textContent?.trim() ?? "";
      if (/^--(?:\s|$)/.test(text) || /^On .+wrote:/.test(text) || /^(?:.+@.+) wrote:/.test(text)) {
        start = node;
      }
    }
    if (start) break;
  }

  const writing = inert.createElement("div");
  const tail = inert.createElement("div");
  if (start) {
    const range = inert.createRange();
    range.setStart(root, 0);
    range.setEndBefore(start);
    writing.append(range.cloneContents());
    range.setStartBefore(start);
    range.setEnd(root, root.childNodes.length);
    tail.append(range.cloneContents());
  } else {
    writing.innerHTML = root.innerHTML;
  }
  // Blank lines just above the quote travel with it, out of the card.
  const blankLines = trimTrailingBlankNodes(writing);
  return { writing: writing.innerHTML, tail: blankLines + tail.innerHTML };
}

/** What a reader would see of some mail with markup and whitespace set
 * aside: its text, and a mark for every image or other embedded content. */
function contentFingerprint(html: string): string {
  const root = inertElement(html);
  // Gmail heads each quote with an attribution line no other copy carries.
  root.querySelectorAll("style, script, .gmail_attr").forEach((node) => node.remove());
  const embedded = root.querySelectorAll(
    "img, picture, video, audio, iframe, object, embed, svg, canvas, table, hr"
  ).length;
  return `${(root.textContent ?? "").replace(/[\s​]+/g, "")}|embedded:${embedded}`;
}

/** Whether two versions of some mail show a reader the same content. */
export function hasSameContent(a: string, b: string): boolean {
  return contentFingerprint(a) === contentFingerprint(b);
}

/**
 * Whether the tail of a draft holds only history the user did not write — the
 * reply card's own signature-and-quote footer for one of `quotable`'s
 * messages, or Gmail's untouched quote of one — so the card may keep it out of
 * sight. Answers typed into a quote or writing below it must stay in view.
 */
export function isUntouchedQuote(
  tail: string,
  quotable: readonly { footer: string; body: string }[]
): boolean {
  const fingerprint = contentFingerprint(tail);
  return (
    fingerprint === contentFingerprint("") ||
    quotable.some(
      ({ footer, body }) =>
        fingerprint === contentFingerprint(footer) || fingerprint === contentFingerprint(body)
    )
  );
}

export function removeEmailHoldOffer(original: string, holdId: string): string {
  const root = document.createElement("div");
  root.innerHTML = original;
  root.querySelectorAll("[data-motion-hold]").forEach((offer) => {
    if (offer.getAttribute("data-motion-hold") === holdId) offer.remove();
  });
  return root.innerHTML;
}
