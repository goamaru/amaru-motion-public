/* About you: facts and links Arturo lets AI drafts use. Pure helpers with no
   server imports, so a client component can share them. */

export interface SharedLink {
  label: string;
  url: string;
}
export interface AboutYou {
  text: string;
  links: SharedLink[];
}

export const ABOUT_YOU_MAX_WORDS = 1500;
export const ABOUT_YOU_MAX_LINKS = 20;
const LABEL_MAX = 80;

export function countWords(text: string): number {
  return text.match(/\S+/g)?.length ?? 0;
}

function isGoodLink(link: unknown): link is SharedLink {
  if (!link || typeof link !== "object") return false;
  const { label, url } = link as { label?: unknown; url?: unknown };
  if (typeof label !== "string" || typeof url !== "string") return false;
  const trimmed = label.trim();
  if (trimmed.length < 1 || trimmed.length > LABEL_MAX) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** Reads the saved links leniently: anything broken is dropped. */
export function parseSharedLinks(value: string): SharedLink[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(isGoodLink)
    .slice(0, ABOUT_YOU_MAX_LINKS)
    .map((link) => ({ label: link.label.trim(), url: link.url }));
}

/** The message to show before saving, or null when it is fine to save. */
export function validateAboutYou(input: AboutYou): string | null {
  if (countWords(input.text) > ABOUT_YOU_MAX_WORDS) return "Keep About you to 1,500 words or fewer.";
  if (input.links.length > ABOUT_YOU_MAX_LINKS) return "Keep this to 20 links or fewer.";
  if (!input.links.every(isGoodLink)) {
    return "Each link needs a label and an address that starts with https:// or http://.";
  }
  return null;
}

/** Keeps the first 1,500 words, cutting the original string so paragraphs survive. */
export function capAboutYouText(text: string): string {
  let seen = 0;
  for (const match of text.matchAll(/\S+/g)) {
    seen += 1;
    if (seen === ABOUT_YOU_MAX_WORDS) return text.slice(0, match.index + match[0].length);
  }
  return text;
}
