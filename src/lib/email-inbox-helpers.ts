/** Pure helpers for the email view. No React, no I/O. */

import {
  dedupeAddressHeader,
  extractDisplayName,
  extractEmail,
  splitAddressHeader,
} from "@/lib/email-addresses";
import { decodeHtmlEntities } from "@/lib/email-body-to-paragraphs";

/**
 * Where a snippet stops being this message and starts quoting the last one.
 * Gmail's API snippet is the raw concatenated text, so a two-word reply
 * arrives as "Noon works. On Thu, Aug 20 … wrote: …" — everything from the
 * boundary on is noise the reader has already seen.
 */
const SNIPPET_QUOTE_BOUNDARIES = [
  // Anchored to a day/month/date so "On the call she wrote:" survives.
  /\bOn\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{1,2}[/.])[\s\S]{0,160}?\bwrote:/,
  /-{3,}\s*Forwarded message\s*-{3,}/i,
  /\bFrom:\s[^]{0,120}?\bSent:/, // Outlook header run
];

/**
 * A snippet fit to display: HTML entities decoded (Gmail's snippet field is
 * entity-encoded — "How&#39;s" otherwise renders verbatim) and the quoted
 * tail cut. Falls back to the decoded original when the cut would leave
 * nothing, so a reply that is ONLY a quote still shows something.
 */
export function cleanSnippet(value: string): string {
  const decoded = decodeHtmlEntities(value ?? "").replace(/\s+/g, " ").trim();
  if (!decoded) return "";

  let cutAt = -1;
  for (const boundary of SNIPPET_QUOTE_BOUNDARIES) {
    const match = boundary.exec(decoded);
    if (match && (cutAt === -1 || match.index < cutAt)) cutAt = match.index;
  }

  const cut = cutAt > 0 ? decoded.slice(0, cutAt).trim() : decoded;
  return cut || decoded;
}

const STOP_TLDS = new Set(["co", "com", "org", "net", "io", "uk", "us", "gov", "edu"]);

export function getInitials(nameOrEmail: string): string {
  const raw = (nameOrEmail ?? "").trim();
  if (!raw) return "";
  const namePart = raw.includes("@") ? raw.split("@")[0].replace(/[._-]+/g, " ") : raw;
  const words = namePart.split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return words[0][0]!.toUpperCase();
  return (words[0][0]! + words[1][0]!).toUpperCase();
}

export function deriveCompanyFromEmail(email: string): string {
  const at = (email ?? "").split("@")[1];
  if (!at) return "";
  const parts = at.split(".").filter(Boolean);
  // Walk from the right past known TLD segments to the org label.
  let i = parts.length - 1;
  while (i > 0 && STOP_TLDS.has(parts[i].toLowerCase())) i--;
  const org = parts[i] ?? "";
  return org ? org.charAt(0).toUpperCase() + org.slice(1) : "";
}

/**
 * Render the recipient line the way Gmail does: every address in the To header,
 * in header order, with the signed-in user shown as "me".
 *
 * Takes the whole header rather than a precomputed "is this to me" boolean — a
 * single address can't describe a message sent to the user *and* someone else,
 * and collapsing the list to "me" hides the other party on an introduction.
 * When the session has no address (`myEmail` empty) every recipient is named,
 * so a missing session degrades to more information rather than less.
 */
export function formatToLine(toHeader: string, myEmail: string): string {
  const self = extractEmail(myEmail ?? "").trim().toLowerCase();

  const names = splitAddressHeader(toHeader ?? "").map((address) => {
    const email = extractEmail(address).trim();
    if (self && email.toLowerCase() === self) return "me";
    // Gmail shows the display name, falling back to the address's local part.
    return extractDisplayName(address) ?? email.split("@")[0] ?? email;
  });

  return `to ${names.join(", ")}`;
}

/** Matches the signed-in address. Without one nothing matches, so a missing
 * session treats every message as someone else's. */
function selfAddressMatcher(currentUserEmail: string): (address: string) => boolean {
  const self = extractEmail(currentUserEmail).trim().toLowerCase();
  return (address) => Boolean(self) && extractEmail(address).trim().toLowerCase() === self;
}

/**
 * Who a plain Reply answers: the sender. A message the user sent — a follow-up
 * nobody has answered yet — answers the people it went to instead, as Gmail
 * does, rather than addressing the user back to themselves; its Cc stays with
 * Reply all. When it went to no one else (a note to self, a Bcc-only send) the
 * reply still goes to the user, so the list is never empty. A From line is
 * kept whole: it names one sender even with a bare comma in the name.
 */
export function buildReplyRecipients(
  message: { from: string; to: string },
  currentUserEmail: string
): string[] {
  const isSelf = selfAddressMatcher(currentUserEmail);
  if (!isSelf(message.from)) return [message.from];

  const others = dedupeAddressHeader(splitAddressHeader(message.to)).filter(
    // An empty group ("undisclosed-recipients:;") names no one to answer.
    (address) => extractEmail(address).includes("@") && !isSelf(address)
  );
  return others.length > 0 ? others : [message.from];
}

/**
 * Build a Reply all recipient set from the message headers. The signed-in
 * address is excluded so sent messages reply to the other participants rather
 * than addressing the user back to themselves.
 */
export function buildReplyAllRecipients(
  message: { from: string; to: string; cc?: string },
  currentUserEmail: string
): { to: string; cc: string } {
  const isSelf = selfAddressMatcher(currentUserEmail);

  const toAddresses = dedupeAddressHeader([
    ...splitAddressHeader(message.from),
    ...splitAddressHeader(message.to),
  ]).filter((address) => !isSelf(address));
  const toEmails = new Set(
    toAddresses.map((address) => extractEmail(address).trim().toLowerCase())
  );
  const ccAddresses = dedupeAddressHeader(splitAddressHeader(message.cc ?? "")).filter(
    (address) => {
      const email = extractEmail(address).trim().toLowerCase();
      return !isSelf(address) && !toEmails.has(email);
    }
  );

  return {
    to: toAddresses.join(", "),
    cc: ccAddresses.join(", "),
  };
}

/**
 * Label dot colours. The design's label palette is blue / green / amber —
 * ember is the one warm accent (selection, focus) and orange is reserved for
 * HubSpot, so neither is used here.
 */
const LABEL_DOT_COLORS = ["#7EA6F0", "#4ADE80", "#E3B34E"] as const;

/**
 * Colour for a label's dot: the user's own Gmail colour when they set one,
 * otherwise a colour derived from the label id so it stays stable across
 * renders (a real account can have ~100 labels, so they must not reshuffle).
 */
export function labelDotColor(labelId: string, gmailColor?: string): string {
  if (gmailColor) return gmailColor;
  const id = labelId ?? "";
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return LABEL_DOT_COLORS[hash % LABEL_DOT_COLORS.length]!;
}
