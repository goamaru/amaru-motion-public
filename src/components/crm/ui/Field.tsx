// Ported from job-toolkit 1fdbc1b; adapted for Motion CRM. src/components/crm/ui/Field.tsx
import type { ReactNode } from "react";

export const inputClass =
  "mt-1.5 w-full rounded-xl border border-border-muted bg-bg px-3 py-2.5 text-sm text-text outline-none transition placeholder:text-text-faint focus:border-heat";
export const textareaClass = `${inputClass} min-h-[88px] resize-y leading-6`;
export function buttonClass(
  variant: "primary" | "secondary" | "link" | "danger" = "secondary",
): string {
  switch (variant) {
    case "primary":
      return "inline-flex items-center gap-2 rounded-xl bg-heat px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-heat-hover disabled:opacity-60";
    case "secondary":
      return "inline-flex items-center gap-2 rounded-xl border border-border-muted bg-white px-4 py-2.5 text-sm font-medium text-text transition hover:bg-bg disabled:opacity-60";
    case "danger":
      return "inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-60";
    case "link":
      return "inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-heat hover:underline disabled:opacity-60";
  }
}
/** A label is the question a person would ask, never a database column. */
export function Field({
  label,
  hint,
  htmlFor,
  className,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  /** Where it sits in a form's grid, say. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `block ${className}` : "block"}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-text-muted">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs leading-5 text-text-muted">{hint}</p>}
    </div>
  );
}
export const cardClass =
  "rounded-2xl border border-border-muted bg-white shadow-sm";
export const sectionTitleClass = "text-sm font-semibold text-text";
