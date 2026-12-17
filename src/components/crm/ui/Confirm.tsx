// Ported from job-toolkit 1fdbc1b; adapted for Motion CRM. src/components/crm/ui/Confirm.tsx
"use client";
import { useEffect, useRef } from "react";

/** Swaps a trigger for its confirmation in place, focus on the confirming verb — unless the person never asked the
 *  question, in which case focus goes to the safe answer so a stray keystroke cannot destroy what they were typing. */
export function Confirm({
  message,
  confirmLabel,
  onConfirm,
  onCancel,
  cancelLabel = "Keep",
  focus = "confirm",
}: {
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  cancelLabel?: string;
  focus?: "confirm" | "cancel";
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    (focus === "cancel" ? cancelRef : confirmRef).current?.focus();
  }, [focus]);
  return (
    <span className="inline-flex flex-wrap items-center gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-900">
      {message}
      <button
        ref={confirmRef}
        type="button"
        onClick={onConfirm}
        className="rounded-lg font-semibold underline"
      >
        {confirmLabel}
      </button>
      <button
        ref={cancelRef}
        type="button"
        onClick={onCancel}
        className="rounded-lg font-medium text-text underline"
      >
        {cancelLabel}
      </button>
    </span>
  );
}
