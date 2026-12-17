"use client";
import { useState } from "react";
import { FileText } from "lucide-react";
import {
  partitionMessageAttachments,
  type GmailMessageAttachment,
} from "@/lib/gmail-message-parts";

export function formatAttachmentSize(size: number): string {
  if (size >= 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.ceil(size / 1024)} KB`;
}

/** "PDF", "DOCX": the file's own extension, which reads better than a type
 * such as "vnd.openxmlformats-officedocument.wordprocessingml.document". */
function fileKind(attachment: GmailMessageAttachment): string {
  const extension = /\.([a-z0-9]{1,8})$/i.exec(attachment.filename)?.[1];
  return (extension ?? attachment.mimeType.split("/").pop() ?? "").toUpperCase();
}

async function download(messageId: string, attachment: GmailMessageAttachment) {
  const res = await fetch(
    `/api/email/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.attachmentId)}`
  );
  if (!res.ok) throw new Error("Download failed");
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = attachment.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * A message's files, each with its own Download button. The Email screen and
 * Today's email cards both draw a message's files with this.
 *
 * Only images the body itself renders are withheld here. A Content-ID is not
 * proof of that — Gmail issues them for ordinary files too — so the body has
 * to be consulted before anything is hidden from the reader.
 */
export function MessageAttachmentList({
  messageId,
  attachments,
  body,
}: {
  messageId: string;
  attachments: GmailMessageAttachment[];
  body: string;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const { downloadable } = partitionMessageAttachments(attachments, body);
  if (downloadable.length === 0) return null;

  return (
    <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 8 }}>
      {downloadable.map((att) => (
        <div
          key={att.attachmentId}
          className="email-attachment-row"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            borderRadius: "var(--rad)",
            border: "0.5px solid var(--wb-accent-20)",
            background: "var(--fill-1)",
            padding: 14,
          }}
        >
          <div style={{ borderRadius: "var(--rad-sm)", background: "var(--wb-accent-12)", padding: 8 }}>
            <FileText size={18} style={{ color: "var(--wb-accent)" }} />
          </div>
          <div className="email-attachment-info" style={{ minWidth: 0, flex: 1 }}>
            <p
              className="email-attachment-name"
              style={{
                margin: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontFamily: "var(--font-sans)",
                fontSize: 12,
                fontWeight: 700,
                color: "var(--t1)",
              }}
            >
              {att.filename}
            </p>
            <p style={{ margin: "3px 0 0", fontFamily: "var(--font-mono)", fontSize: 9, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
              {formatAttachmentSize(att.size)} • {fileKind(att)}
            </p>
            {failed.has(att.attachmentId) && (
              <p role="alert" style={{ margin: "3px 0 0", fontSize: 11, color: "var(--wb-accent)" }}>
                Couldn&apos;t download this file. Try again.
              </p>
            )}
          </div>
          <button
            type="button"
            className="act-btn ai"
            style={{ flexShrink: 0 }}
            onClick={async () => {
              setFailed((current) => {
                const next = new Set(current);
                next.delete(att.attachmentId);
                return next;
              });
              try {
                await download(messageId, att);
              } catch (err) {
                console.error("Attachment download failed:", err);
                setFailed((current) => new Set(current).add(att.attachmentId));
              }
            }}
          >
            Download
          </button>
        </div>
      ))}
    </div>
  );
}
