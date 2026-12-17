"use client";
import type { DealInvoice } from "@/lib/crm/types";
import { dateLabel, moneyExact } from "../ui/Badges";
import { buttonClass } from "../ui/Field";

// Wave's words for where an invoice stands, in plain ones. SAVED is approved but
// not sent: it counts, and the chip makes it visible.
const STATUS: Record<string, string> = {
  DRAFT: "Draft",
  SAVED: "Not sent",
  SENT: "Sent",
  VIEWED: "Viewed",
  PARTIAL: "Partly paid",
  PAID: "Paid",
  OVERPAID: "Overpaid",
  OVERDUE: "Overdue",
  UNPAID: "Unpaid",
};
const chipClass = (status: string) =>
  status === "OVERDUE"
    ? "crm-badge crm-badge-hot"
    : ["SENT", "VIEWED", "PARTIAL"].includes(status)
      ? "crm-badge crm-badge-blue"
      : "crm-badge";

export function InvoiceRow({
  invoice: i,
  nameId,
  busy,
  onMatch,
  onToggle,
}: {
  invoice: DealInvoice;
  nameId: string;
  busy: boolean;
  /** Missing where work can't be matched: a draft, one left out, or another currency. */
  onMatch?: () => void;
  onToggle: () => void;
}) {
  return (
    <li
      className={`crm-billing-row crm-billing-invoice${i.left_out ? " crm-billing-out" : ""}`}
    >
      <strong id={nameId}>{`#${i.invoice_number}`}</strong>
      <span>{dateLabel(i.invoice_date)}</span>
      <span className="crm-billing-grow">{i.customer_name}</span>
      <span className={chipClass(i.status)}>
        {STATUS[i.status] ?? i.status.charAt(0) + i.status.slice(1).toLowerCase()}
      </span>
      {i.left_out && <span className="crm-badge">Left out</span>}
      <span className="crm-billing-amount">
        {moneyExact(i.total_cents, i.currency)}
      </span>
      <span className="crm-billing-actions">
        {i.view_url?.startsWith("https://") && (
          <a
            href={i.view_url}
            target="_blank"
            rel="noreferrer"
            aria-describedby={nameId}
          >
            View in Wave
          </a>
        )}
        {onMatch && (
          <button
            type="button"
            className={buttonClass("link")}
            disabled={busy}
            aria-describedby={nameId}
            onClick={onMatch}
          >
            Match work
          </button>
        )}
        <button
          type="button"
          className={buttonClass("link")}
          disabled={busy}
          aria-describedby={nameId}
          onClick={onToggle}
        >
          {i.left_out ? "Count it" : "Leave out"}
        </button>
      </span>
      {i.lines.length > 0 && (
        <details className="crm-billing-lines">
          <summary>
            {`${i.lines.length} ${i.lines.length === 1 ? "line" : "lines"}`}
          </summary>
          <ul>
            {i.lines.map((line, n) => {
              const count = Number(line.quantity);
              return (
                <li key={n}>
                  <span>
                    {`${line.description ?? "No description"}${Number.isFinite(count) && count !== 1 ? ` × ${count}` : ""}`}
                  </span>
                  <span>{moneyExact(line.total_cents, i.currency)}</span>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </li>
  );
}
