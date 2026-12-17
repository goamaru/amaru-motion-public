export interface ParsedEmailAddress {
  raw: string;
  email: string;
  displayName: string | null;
}

export function extractEmail(value: string): string {
  const match = value.match(/<([^>]+)>/);
  if (match) return match[1].trim();
  return value.trim();
}

export function extractDisplayName(value: string): string | null {
  const trimmed = value.trim();
  const angleIndex = trimmed.lastIndexOf("<");
  if (angleIndex === -1) return null;

  const maybeName = trimmed.slice(0, angleIndex).trim().replace(/^"|"$/g, "").trim();
  return maybeName || null;
}

export function formatAddress(email: string, displayName?: string | null): string {
  const cleanEmail = extractEmail(email).trim();
  if (!cleanEmail) return "";

  const cleanName = displayName?.trim().replace(/\s+/g, " ") ?? "";
  if (!cleanName) return cleanEmail;

  const quotedName = /[",]/.test(cleanName)
    ? `"${cleanName.replace(/"/g, '\\"')}"`
    : cleanName;

  return `${quotedName} <${cleanEmail}>`;
}

export function splitAddressHeader(value: string): string[] {
  if (!value.trim()) return [];

  const addresses: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < value.length; i += 1) {
    const character = value[i];
    const previous = value[i - 1];

    if (character === '"' && previous !== "\\") {
      inQuotes = !inQuotes;
    } else if (character === "<" && !inQuotes) {
      angleDepth += 1;
    } else if (character === ">" && !inQuotes && angleDepth > 0) {
      angleDepth -= 1;
    }

    if (character === "," && !inQuotes && angleDepth === 0) {
      const address = current.trim();
      if (address) addresses.push(address);
      current = "";
      continue;
    }

    current += character;
  }

  const finalAddress = current.trim();
  if (finalAddress) addresses.push(finalAddress);

  return addresses;
}

/** An address Gmail takes, alone or after a name: ana@example.com. */
function isCompleteRecipient(raw: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(extractEmail(raw));
}

/**
 * The complete addresses on a recipient line, as written. A name or address
 * still being typed ("brian") is left out, so the composer's quiet save can
 * keep a draft in Gmail, which refuses a line holding anything else.
 */
export function completeRecipients(value: string): string {
  return splitAddressHeader(value).filter(isCompleteRecipient).join(", ");
}

/** What's on a recipient line that isn't a complete address yet ("brian"). */
export function incompleteRecipients(value: string): string[] {
  return splitAddressHeader(value).filter((raw) => !isCompleteRecipient(raw));
}

export function dedupeAddressHeader(values: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const value of values) {
    const normalizedEmail = extractEmail(value).trim().toLowerCase();
    if (!normalizedEmail || seen.has(normalizedEmail)) continue;
    seen.add(normalizedEmail);
    unique.push(value.trim());
  }

  return unique;
}

export function normalizeAddressHeader(value: string): string {
  return dedupeAddressHeader(splitAddressHeader(value)).join(", ");
}

export function parseAddressHeader(value: string): ParsedEmailAddress[] {
  return dedupeAddressHeader(splitAddressHeader(value))
    .map((raw) => ({
      raw,
      email: extractEmail(raw),
      displayName: extractDisplayName(raw),
    }))
    .filter((address) => Boolean(address.email));
}

/**
 * The first address on a header, whole. An unquoted comma in a display name
 * ("Varga, Aaron <a.varga@example.com>") splits off pieces that address no one;
 * they belong to the name of the address after them. The email always comes
 * from that address itself, never from a stray piece.
 */
export function parseFirstAddress(value: string): ParsedEmailAddress | null {
  const pieces = splitAddressHeader(value);
  const end = pieces.findIndex((piece) => extractEmail(piece).includes("@"));
  if (end === -1) return parseAddressHeader(value)[0] ?? null;

  const raw = pieces.slice(0, end + 1).join(", ");
  return { raw, email: extractEmail(pieces[end]), displayName: extractDisplayName(raw) };
}
