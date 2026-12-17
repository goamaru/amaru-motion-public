"use client";
import { useState } from "react";
import type { DealInvoice, DealWork } from "@/lib/crm/types";
import { crmApi } from "../api";
import { ResourceError } from "../CrmProvider";
import { dateLabel, moneyExact } from "../ui/Badges";
import { buttonClass } from "../ui/Field";
import { CancelButton, Modal, useUnsaved } from "../ui/Overlay";
import type { Act } from "./DealBilling";

/**
 * What arrives ticked: the lines already on this invoice. A new invoice has none,
 * and then the lines last copied for Wave arrive ticked only if together they
 * come to exactly the invoice's total. That comes from what was copied, not a
 * guess, and nothing moves until Save.
 */
function initialTicks(invoice: DealInvoice, lines: DealWork[]): Set<string> {
  const onInvoice = lines.filter((w) => w.invoice_id === invoice.id);
  if (onInvoice.length > 0) return new Set(onInvoice.map((w) => w.id));
  const copied = lines.filter((w) => w.copied_at !== null);
  const total = copied.reduce((sum, w) => sum + w.amount_cents, 0);
  return new Set(
    copied.length > 0 && total === invoice.total_cents
      ? copied.map((w) => w.id)
      : [],
  );
}

export function MatchWork({
  invoice,
  work,
  act,
  busy,
  onClose,
}: {
  invoice: DealInvoice;
  work: DealWork[];
  act: Act;
  busy: boolean;
  onClose: () => void;
}) {
  // The lines still to bill, and the ones this invoice already covers.
  const lines = work.filter(
    (w) => w.invoice_id === null || w.invoice_id === invoice.id,
  );
  const [ticked, setTicked] = useState(() => initialTicks(invoice, lines)),
    [error, setError] = useState("");
  const unsaved = useUnsaved([...ticked].sort());
  const chosen = lines.filter((w) => ticked.has(w.id)),
    sum = chosen.reduce((total, w) => total + w.amount_cents, 0);
  const money = (cents: number) => moneyExact(cents, invoice.currency);
  async function save() {
    const message = await act(() =>
      crmApi(`invoices/${invoice.id}/match`, {
        work_ids: chosen.map((w) => w.id),
      }),
    );
    if (message === null) onClose();
    else setError(message);
  }
  return (
    <Modal
      title={`Match work to invoice #${invoice.invoice_number}`}
      onClose={onClose}
      unsaved={unsaved}
      footer={
        <>
          <CancelButton disabled={busy} />
          <button
            type="button"
            className={buttonClass("primary")}
            disabled={busy || lines.length === 0}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      {lines.length === 0 ? (
        <p className="crm-muted">
          No lines to match yet. Add work in To bill first.
        </p>
      ) : (
        <>
          <p className="crm-muted">Tick the lines this invoice covers.</p>
          <div className="crm-billing-picks">
            {lines.map((w) => (
              <label key={w.id} className="crm-check crm-billing-pick">
                <input
                  type="checkbox"
                  checked={ticked.has(w.id)}
                  onChange={() =>
                    setTicked((all) => {
                      const next = new Set(all);
                      if (!next.delete(w.id)) next.add(w.id);
                      return next;
                    })
                  }
                />
                <span className="crm-billing-grow">
                  {`${dateLabel(w.worked_on)} · ${w.description}`}
                </span>
                <span className="crm-billing-amount">
                  {moneyExact(w.amount_cents, w.currency)}
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      {lines.length > 0 && (
        <>
          <p className="crm-billing-total">
            {`Ticked ${money(sum)} of ${money(invoice.total_cents)}`}
          </p>
          {sum !== invoice.total_cents && (
            <p className="crm-billing-note">
              {`Lines ${money(sum)}, invoice ${money(invoice.total_cents)}`}
            </p>
          )}
        </>
      )}
      <ResourceError message={error} />
    </Modal>
  );
}
