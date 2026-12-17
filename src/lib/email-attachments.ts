export const MAX_TOTAL_ATTACHMENT_BYTES = 18 * 1024 * 1024;
export const MAX_ATTACHMENT_FILENAME_LENGTH = 255;

export interface EmailAttachment {
  filename: string;
  mimeType: string;
  content: Buffer;
  /** Preserves inline Gmail images referenced by `cid:` URLs in the HTML body. */
  contentId?: string;
}

export interface EmailAttachmentMetadata {
  filename: string;
  mimeType: string;
  size: number;
}

interface SerializedEmailAttachment extends EmailAttachmentMetadata {
  contentBase64: string;
  contentId?: string;
}

const BLOCKED_EXTENSIONS = new Set([
  "exe", "scr", "bat", "cmd", "com", "msi", "cpl", "dll",
  "js", "mjs", "vbs", "vbe", "wsf", "wsh", "ps1", "psm1", "jse", "hta",
  "lnk", "jar", "app", "reg", "pif", "sh",
]);

const BLOCKED_MIME_PATTERN =
  /^application\/(x-)?(msdownload|msdos-program|executable|java-archive|bat|sh|shellscript|x-sh|x-csh|x-perl)$/i;

function normalizeFilename(filename: string): string {
  const stripped = filename.replace(/[\r\n\x00]/g, " ").trim();
  if (!stripped) return "attachment";
  return stripped.length > MAX_ATTACHMENT_FILENAME_LENGTH
    ? stripped.slice(0, MAX_ATTACHMENT_FILENAME_LENGTH)
    : stripped;
}

function normalizeMimeType(mimeType: string | undefined): string {
  const cleaned = mimeType?.replace(/[\r\n]/g, "").trim() ?? "";
  if (!cleaned) return "application/octet-stream";
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(cleaned)) {
    return "application/octet-stream";
  }
  return cleaned.toLowerCase();
}

function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "";
  return filename.slice(dot + 1).toLowerCase();
}

export function isBlockedAttachment(filename: string, mimeType: string): boolean {
  const ext = getFileExtension(filename);
  if (ext && BLOCKED_EXTENSIONS.has(ext)) return true;
  if (BLOCKED_MIME_PATTERN.test(mimeType)) return true;
  return false;
}

export async function parseEmailAttachmentsFromFormData(
  formData: FormData
): Promise<EmailAttachment[]> {
  const files = formData
    .getAll("attachments")
    .filter((entry): entry is File => typeof entry !== "string");

  if (files.length === 0) return [];

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    throw new Error(
      `Attachments exceed the ${Math.floor(MAX_TOTAL_ATTACHMENT_BYTES / (1024 * 1024))} MB limit`
    );
  }

  return Promise.all(
    files.map(async (file) => {
      const filename = normalizeFilename(file.name);
      const mimeType = normalizeMimeType(file.type);
      if (isBlockedAttachment(filename, mimeType)) {
        throw new Error(
          `Attachment "${filename}" is a blocked file type (executable or script). Rename or zip the file before sending.`
        );
      }
      return {
        filename,
        mimeType,
        content: Buffer.from(await file.arrayBuffer()),
      };
    })
  );
}

export function serializeEmailAttachments(
  attachments: EmailAttachment[] | undefined
): SerializedEmailAttachment[] | null {
  if (!attachments?.length) return null;

  return attachments.map((attachment) => ({
    filename: normalizeFilename(attachment.filename),
    mimeType: normalizeMimeType(attachment.mimeType),
    size: attachment.content.length,
    contentBase64: attachment.content.toString("base64"),
    ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
  }));
}

export function deserializeEmailAttachments(value: unknown): EmailAttachment[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.filename !== "string" ||
      typeof entry.contentBase64 !== "string"
    ) {
      return [];
    }

    const mimeType =
      typeof entry.mimeType === "string"
        ? normalizeMimeType(entry.mimeType)
        : "application/octet-stream";

    return [
      {
        filename: normalizeFilename(entry.filename),
        mimeType,
        content: Buffer.from(entry.contentBase64, "base64"),
        ...(typeof entry.contentId === "string" && entry.contentId.trim()
          ? { contentId: entry.contentId.trim() }
          : {}),
      },
    ];
  });
}

export function toEmailAttachmentMetadata(
  attachments: EmailAttachment[] | undefined
): EmailAttachmentMetadata[] {
  if (!attachments?.length) return [];

  return attachments.map((attachment) => ({
    filename: normalizeFilename(attachment.filename),
    mimeType: normalizeMimeType(attachment.mimeType),
    size: attachment.content.length,
  }));
}

export function toSerializedAttachmentMetadata(
  value: unknown
): EmailAttachmentMetadata[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.filename !== "string"
    ) {
      return [];
    }

    return [
      {
        filename: normalizeFilename(entry.filename),
        mimeType:
          typeof entry.mimeType === "string"
            ? normalizeMimeType(entry.mimeType)
            : "application/octet-stream",
        size:
          typeof entry.size === "number" && Number.isFinite(entry.size)
            ? entry.size
            : typeof entry.contentBase64 === "string"
              ? Buffer.from(entry.contentBase64, "base64").length
              : 0,
      },
    ];
  });
}
