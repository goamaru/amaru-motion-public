/**
 * Pure markdown→HTML rendering for KITT's chat replies. No React, no I/O.
 *
 * Extracted from `src/components/chat-panel.tsx` (Command rail's KITT thread)
 * so the same real-conversation markdown — tables, lists, bold, inline code —
 * renders identically wherever the shared chat thread is shown, including the
 * standalone Chat screen (`src/components/workbench/chat-screen.tsx`). Both
 * call `markdownToHtml` and then run the result through DOMPurify themselves
 * (a DOM API, so it stays at the call site, not in this node-safe module).
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function renderInlineMarkdown(value: string): string {
  // Parse text before creating tags: formatting must never rewrite an href or
  // turn a quoted email's HTML into executable markup.
  const tokens = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]\n]+)\]\(([^\s)]+)\)/g;
  let html = "";
  let end = 0;
  for (const match of value.matchAll(tokens)) {
    html += escapeHtml(value.slice(end, match.index));
    const [, code, bold, label, href] = match;
    if (code !== undefined) html += `<code>${escapeHtml(code)}</code>`;
    else if (bold !== undefined) html += `<strong>${escapeHtml(bold)}</strong>`;
    else {
      let safe: URL | null = null;
      try {
        const url = new URL(href);
        if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) safe = url;
      } catch { /* Invalid and relative links stay readable text. */ }
      html += safe
        ? `<a href="${escapeHtml(safe.href).replaceAll('"', "&quot;")}" target="_blank" rel="noopener noreferrer" class="underline underline-offset-2">${escapeHtml(label)}</a>`
        : escapeHtml(match[0]);
    }
    end = match.index! + match[0].length;
  }
  return html + escapeHtml(value.slice(end));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function markdownToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const html: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const rawLine = lines[index];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    const fence = trimmed.match(/^```([A-Za-z0-9_-]+)?\s*$/);
    if (fence) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index].trim())) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;

      const languageClass = fence[1] ? ` language-${fence[1]}` : "";
      html.push(
        `<pre class="my-2 overflow-x-auto rounded-md bg-black/30 p-2 text-[11px]"><code class="whitespace-pre${languageClass}">${escapeHtml(
          codeLines.join("\n")
        )}</code></pre>`
      );
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const tag = heading[1].length === 1 ? "h3" : "h4";
      const classes =
        tag === "h3"
          ? "mt-2 mb-1 text-[13px] font-semibold text-white/85"
          : "mt-1 mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-white/75";
      html.push(`<${tag} class="${classes}">${renderInlineMarkdown(heading[2])}</${tag}>`);
      index += 1;
      continue;
    }

    if (/^([-*_])(?:\s*\1){2,}$/.test(trimmed)) {
      html.push('<hr class="my-2 border-0 border-t border-white/10">');
      index += 1;
      continue;
    }

    const nextLine = lines[index + 1]?.trim() ?? "";
    const isTable =
      trimmed.includes("|") &&
      /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(nextLine);

    if (isTable) {
      const headers = splitTableRow(trimmed);
      const rows: string[][] = [];
      index += 2;

      while (index < lines.length && lines[index].trim().includes("|")) {
        rows.push(splitTableRow(lines[index]));
        index += 1;
      }

      html.push(
        `<div class="overflow-x-auto"><table class="w-full border-collapse text-left text-[11px]"><thead><tr>${headers
          .map(
            (header) =>
              `<th class="border-b border-white/10 px-2 py-1 font-semibold">${renderInlineMarkdown(header)}</th>`
          )
          .join("")}</tr></thead><tbody>${rows
          .map(
            (row) =>
              `<tr>${row
                .map(
                  (cell) =>
                    `<td class="border-b border-white/5 px-2 py-1 align-top">${renderInlineMarkdown(cell)}</td>`
                )
                .join("")}</tr>`
          )
          .join("")}</tbody></table></div>`
      );
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^[-*]\s+/, ""));
        index += 1;
      }
      html.push(
        `<ul class="list-disc space-y-1 pl-4">${items
          .map((item) => `<li>${renderInlineMarkdown(item)}</li>`)
          .join("")}</ul>`
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+\.\s+/, ""));
        index += 1;
      }
      html.push(
        `<ol class="list-decimal space-y-1 pl-4">${items
          .map((item) => `<li>${renderInlineMarkdown(item)}</li>`)
          .join("")}</ol>`
      );
      continue;
    }

    const standaloneStrong = trimmed.match(/^\*\*(.+)\*\*$/);
    if (standaloneStrong) {
      html.push(
        `<h4 class="mt-1 mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-white/75">${renderInlineMarkdown(
          standaloneStrong[1]
        )}</h4>`
      );
      index += 1;
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index].trim();
      const following = lines[index + 1]?.trim() ?? "";
      const startsTable =
        current.includes("|") &&
        /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(following);

      if (
        !current ||
        /^[-*]\s+/.test(current) ||
        /^\d+\.\s+/.test(current) ||
        startsTable ||
        /^\*\*(.+)\*\*$/.test(current) ||
        /^```/.test(current) ||
        /^#{1,6}\s+/.test(current) ||
        /^([-*_])(?:\s*\1){2,}$/.test(current)
      ) {
        break;
      }

      paragraphLines.push(current);
      index += 1;
    }

    if (paragraphLines.length > 0) {
      html.push(
        `<p>${renderInlineMarkdown(paragraphLines.join(" "))}</p>`
      );
      continue;
    }

    index += 1;
  }

  return html.join("");
}

/** Shared DOMPurify config for rendering `markdownToHtml`'s output — both the
 *  Command rail's compact bubbles and the Chat screen's Ledger bubbles use
 *  exactly this allow-list, so a table/list/code block never sneaks through
 *  as an unstyled tag on one screen but not the other. */
export const CHAT_MARKDOWN_ALLOWED_TAGS = [
  "a",
  "p",
  "strong",
  "em",
  "code",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "div",
  "pre",
  "h3",
  "h4",
  "hr",
] as const;

export const CHAT_MARKDOWN_ALLOWED_ATTR = ["class", "href", "target", "rel"] as const;
