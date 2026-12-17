import { FileEdit } from "lucide-react";

/** A saved Gmail draft is unsent, even when it appears inside a conversation. */
export function DraftStatus() {
  return (
    <span className="email-draft-status">
      <FileEdit size={13} aria-hidden />
      Draft · Not sent
    </span>
  );
}
