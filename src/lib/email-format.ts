function decodeHtmlEntity(entity: string): string {
  switch (entity.toLowerCase()) {
    case "&nbsp;":
      return " ";
    case "&amp;":
      return "&";
    case "&lt;":
      return "<";
    case "&gt;":
      return ">";
    case "&quot;":
      return '"';
    case "&#39;":
    case "&apos;":
      return "'";
    default:
      return entity;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function plainTextToHtml(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";

  const paragraphs = trimmed
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  return paragraphs
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

export function ensureHtmlEmailBody(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return /<\/?[a-z][\s\S]*>/i.test(trimmed) ? trimmed : plainTextToHtml(trimmed);
}

export interface MailtoLink {
  to: string;
  cc: string;
  subject: string;
  body: string;
}

/** Parse an email link so the app can open its own composer instead of macOS Mail. */
export function parseMailtoLink(href: string): MailtoLink | null {
  if (!/^mailto:/i.test(href.trim())) return null;

  try {
    const url = new URL(href.trim());
    const to = decodeURIComponent(url.pathname).trim();
    return {
      to,
      cc: url.searchParams.get("cc")?.trim() ?? "",
      subject: url.searchParams.get("subject")?.trim() ?? "",
      body: url.searchParams.get("body") ?? "",
    };
  } catch {
    return null;
  }
}

/** Drop the spaces and tabs before each line break. `/[ \t]+\n/` rescans a long
 * run of spaces from every position when no line break follows it — quadratic
 * on a body the AI drafter reads from an arbitrary sender. */
export function trimSpacesBeforeLineBreaks(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let end = line.length;
      while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end -= 1;
      return line.slice(0, end);
    })
    .join("\n");
}

export function htmlToPlainText(value: string): string {
  if (!value.trim()) return "";

  // `[^<>]` rather than `[^>]`: a tag cannot contain "<", and excluding it keeps
  // a flood of unclosed "<" from being rescanned to the end at every position.
  return trimSpacesBeforeLineBreaks(
    value
      .replace(/<head[\s\S]*?<\/head>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|section|article|blockquote|h[1-6]|tr)>/gi, "\n")
      .replace(/<(ul|ol)[^<>]*>/gi, "\n")
      .replace(/<li[^<>]*>/gi, "- ")
      .replace(/<\/li>/gi, "\n")
      .replace(/<[^<>]+>/g, "")
      .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/gi, (match) => decodeHtmlEntity(match))
      .replace(/\r/g, "")
      .replace(/\n{3,}/g, "\n\n")
  ).trim();
}
