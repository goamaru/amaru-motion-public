/**
 * How a person's name reads in Motion, wherever it comes from: an email
 * header, a CRM record, a calendar invite. Pure, with no imports, so both
 * server code (the email drafter) and the browser (Home) can use it.
 */

/** Generic suffixes after a comma — "Aaron Varga, PhD" is not "Last, First". */
const NAME_SUFFIXES =
  /^(?:jr|sr|ii|iii|iv|phd|md|esq|mba|jd|dds|cpa)\.?$/i;

/** A leading honorific to drop before greeting — "Dr Aaron Varga" → "Aaron". */
const HONORIFICS = /^(?:mr|mrs|ms|mx|dr|prof|rev|sir|hon)\.?$/i;

/** Tokens that mark an organization rather than a person. */
const ORG_MARKERS = new Set([
  "inc",
  "llc",
  "ltd",
  "corp",
  "co",
  "company",
  "group",
  "team",
  "council",
  "foundation",
  "institute",
  "association",
  "partners",
  "holdings",
  "university",
  "dept",
  "department",
  "office",
  "support",
  "sales",
  "info",
  "noreply",
  "no-reply",
  "admin",
  "billing",
  "notifications",
]);

const isOrgMarker = (token: string) =>
  ORG_MARKERS.has(token.toLowerCase().replace(/\.+$/, ""));

/**
 * First name from an RFC-5322 `From` value, or null when there is no person
 * to greet by name.
 *
 * Handles "Last, First" (Outlook/Exchange), a leading honorific ("Dr Aaron
 * Varga"), and a trailing suffix after a comma ("Aaron Varga, PhD"). Returns
 * null for organizations ("Valley EDC") rather than guessing — the
 * model still sees the raw `From:` line and can decide for itself.
 *
 * Pure and sync, so it does NOT belong in `gatherDraftFacts` — that function is
 * async for settings and calendar I/O and never sees the message context.
 */
export function deriveRecipientFirstName(from: string): string | null {
  const displayName = from.replace(/<[^>]*>/g, "").trim();
  // A bare address leaves either nothing or the address itself behind.
  if (!displayName || displayName.includes("@")) return null;

  const unquoted = displayName.replace(/^["']|["']$/g, "").trim();
  if (!unquoted) return null;

  // "Varga, Aaron" — take the segment after the comma, unless it's a suffix
  // ("Aaron Varga, PhD"), in which case the name was before the comma.
  let remaining = unquoted;
  const commaIndex = unquoted.indexOf(",");
  if (commaIndex !== -1) {
    const beforeComma = unquoted.slice(0, commaIndex).trim();
    const afterComma = unquoted.slice(commaIndex + 1).trim();
    const afterCommaFirstToken = afterComma.split(/\s+/)[0] ?? "";
    remaining = NAME_SUFFIXES.test(afterCommaFirstToken)
      ? beforeComma
      : afterComma;
  }

  // Drop a leading honorific ("Dr Aaron Varga", "Ms. Anna Müller").
  const tokens = remaining.split(/\s+/).filter(Boolean);
  if (tokens.length > 0 && HONORIFICS.test(tokens[0])) {
    tokens.shift();
  }
  if (tokens.length === 0) return null;

  // An organization has no first name — refuse to guess one.
  const looksLikeOrganization =
    tokens.length >= 4 ||
    tokens.some(
      (token) =>
        token.length >= 2 &&
        token === token.toUpperCase() &&
        /\p{L}/u.test(token)
    ) ||
    tokens.some(isOrgMarker);
  if (looksLikeOrganization) return null;

  const first = tokens[0];
  return first && /^\p{L}(?:[\p{L}'’-]*\p{L})?$/u.test(first) ? first : null;
}

/**
 * A stored name as people say it: "Ortega, Lena" reads "Lena Ortega". Only a
 * single comma between two parts flips; "Lena Ortega, PhD" keeps its suffix,
 * an organisation ("Acme, Inc.") isn't a "Last, First", and anything else is
 * left as written, trimmed.
 */
export function displayPersonName(name: string): string {
  const parts = name.split(",").map((part) => part.trim());
  if (parts.length !== 2) return name.trim();
  const [last, first] = parts;
  if (!first) return last;
  const firstTokens = first.split(/\s+/);
  if (!last || NAME_SUFFIXES.test(firstTokens[0] ?? "") || firstTokens.some(isOrgMarker))
    return name.trim();
  return `${first} ${last}`;
}

/** A stored name's first name: "Sam" for "Sam Corbin" and for "Corbin, Sam". */
export function firstNameOf(name: string): string {
  return displayPersonName(name).split(/\s+/)[0] ?? "";
}
