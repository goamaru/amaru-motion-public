export interface GmailMessagePartHeaderLike {
  name?: string | null;
  value?: string | null;
}

export interface GmailMessagePartLike {
  body?: {
    attachmentId?: string | null;
    size?: number | null;
  } | null;
  filename?: string | null;
  headers?: GmailMessagePartHeaderLike[] | null;
  mimeType?: string | null;
  parts?: GmailMessagePartLike[] | null;
}

export interface GmailMessageAttachment {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Normalized Content-ID without the surrounding angle brackets. */
  contentId?: string;
  /**
   * The sender's declared Content-Disposition (RFC 2183). This — not the
   * presence of a Content-ID — is what says whether a part is meant to be
   * downloaded. Absent when the sender omitted the header.
   */
  disposition?: "attachment" | "inline";
}

function getPartHeader(
  headers: GmailMessagePartHeaderLike[] | null | undefined,
  name: string
): string {
  return headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

export function normalizeContentId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return trimmed.replace(/^<+/, "").replace(/>+$/, "");
}

/**
 * Normalize the target of a `cid:` URL so it can be compared with a
 * Content-ID header. HTML authors percent-encode these; headers never are.
 */
export function normalizeCidReference(value: string): string {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // A malformed escape should leave the reference unresolved, not throw.
  }
  return normalizeContentId(decoded);
}

function parseDisposition(value: string): "attachment" | "inline" | undefined {
  const token = value.split(";")[0]?.trim().toLowerCase();
  return token === "attachment" || token === "inline" ? token : undefined;
}

function inlineFilename(index: number, mimeType: string): string {
  const extensionByMimeType: Record<string, string> = {
    "image/gif": "gif",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };
  const extension = extensionByMimeType[mimeType.toLowerCase()] ?? "bin";
  return `inline-image-${index + 1}.${extension}`;
}

/**
 * Flatten Gmail's nested multipart tree while preserving Content-ID metadata.
 * Inline images are ordinary attachment parts whose HTML references use
 * `cid:<Content-ID>`; without this header the browser cannot join the two.
 */
export function extractMessageAttachments(
  payload: GmailMessagePartLike | null | undefined
): GmailMessageAttachment[] {
  const attachments: GmailMessageAttachment[] = [];

  function visit(part: GmailMessagePartLike): void {
    const attachmentId = part.body?.attachmentId?.trim();
    const contentId = normalizeContentId(getPartHeader(part.headers, "Content-ID"));
    const disposition = parseDisposition(
      getPartHeader(part.headers, "Content-Disposition")
    );
    const mimeType = part.mimeType?.trim() || "application/octet-stream";
    const filename = part.filename?.trim() || "";

    if (attachmentId && (filename || contentId)) {
      attachments.push({
        attachmentId,
        filename: filename || inlineFilename(attachments.length, mimeType),
        mimeType,
        size: part.body?.size ?? 0,
        ...(contentId ? { contentId } : {}),
        ...(disposition ? { disposition } : {}),
      });
    }

    part.parts?.forEach(visit);
  }

  payload?.parts?.forEach(visit);
  return attachments;
}

/** Every `cid:` target the body references, normalized and lowercased. */
function referencedContentIds(html: string): Set<string> {
  const references = new Set<string>();
  // Covers both `<img src="cid:x">` and `url(cid:x)` in inline CSS.
  for (const match of html.matchAll(/cid:([^"'\s)>\\]+)/gi)) {
    const reference = normalizeCidReference(match[1]).toLowerCase();
    if (reference) references.add(reference);
  }
  return references;
}

export interface PartitionedAttachments {
  /** Shown as attachment cards and counted by the paperclip. */
  downloadable: GmailMessageAttachment[];
  /** Already drawn inside the body by a `cid:` reference, so not listed twice. */
  inline: GmailMessageAttachment[];
}

/**
 * Split a message's parts the way Gmail does, using the two signals that
 * actually carry the sender's intent.
 *
 * A Content-ID alone means only that a part is *addressable* — Gmail and
 * Outlook stamp one on ordinary attachments all the time — so it must never
 * decide this on its own. A part is hidden from the download list only when
 * the sender did not mark it `attachment` *and* the body genuinely renders it.
 * Anything unreferenced stays downloadable: an extra card is a blemish, a
 * silently dropped file is lost mail.
 */
export function partitionMessageAttachments(
  attachments: GmailMessageAttachment[],
  html: string | null | undefined
): PartitionedAttachments {
  const references = referencedContentIds(html ?? "");
  const downloadable: GmailMessageAttachment[] = [];
  const inline: GmailMessageAttachment[] = [];

  for (const attachment of attachments) {
    const contentId = attachment.contentId?.trim().toLowerCase();
    const isRenderedInline =
      attachment.disposition !== "attachment" &&
      !!contentId &&
      references.has(contentId);

    (isRenderedInline ? inline : downloadable).push(attachment);
  }

  return { downloadable, inline };
}
