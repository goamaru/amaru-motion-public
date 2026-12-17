"use client";
import { useId, useState } from "react";
import type { DealBilling, DealWork } from "@/lib/crm/types";
import { crmApi } from "../api";
import { ResourceError } from "../CrmProvider";
import { dateLabel, moneyExact } from "../ui/Badges";
import { buttonClass } from "../ui/Field";
import type { Act } from "./DealBilling";
import { WorkForm } from "./WorkForm";

const lines = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;

export function ToBill({
  dealId,
  billing,
  currency,
  act,
  busy,
}: {
  dealId: string;
  billing: DealBilling;
  currency: string;
  act: Act;
  busy: boolean;
}) {
  const uid = useId();
  const [editing, setEditing] = useState<string | null>(null),
    [error, setError] = useState(""),
    [copied, setCopied] = useState("");
  const open = billing.work.filter((w) => w.invoice_id === null),
    billed = billing.work.filter((w) => w.invoice_id !== null);
  const { notBilledCents, notBilledCount } = billing.summary;
  async function run(task: () => Promise<unknown>) {
    setCopied("");
    const message = await act(task);
    setError(message ?? "");
    return message === null;
  }
  async function copy() {
    setCopied("");
    const text = open
      .map(
        (w) =>
          `${dateLabel(w.worked_on)} — ${w.description} — ${moneyExact(w.amount_cents, w.currency)}`,
      )
      .join("\n");
    const message = await act(async () => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        throw new Error(
          "Motion couldn't copy to the clipboard, so nothing was marked as copied.",
        );
      }
      try {
        await crmApi(`deals/${dealId}/copied`, {
          work_ids: open.map((w) => w.id),
        });
      } catch (e) {
        throw new Error(
          `The lines are copied, but Motion couldn't mark them as copied. ${(e as Error).message}`,
        );
      }
    });
    setError(message ?? "");
    if (message === null)
      setCopied(
        `Copied ${lines(open.length)}. Paste ${open.length === 1 ? "it" : "them"} into a new Wave invoice.`,
      );
  }
  const invoiceNumber = (w: DealWork) =>
    billing.invoices.find((i) => i.id === w.invoice_id)?.invoice_number;
  return (
    <section className="crm-summary crm-billing">
      <div className="crm-section-heading">
        <h2>To bill</h2>
        {open.length > 0 && (
          <button
            type="button"
            className={buttonClass()}
            disabled={busy}
            onClick={() => void copy()}
          >
            Copy for Wave
          </button>
        )}
      </div>
      <p className="crm-billing-total">
        {notBilledCount === 0
          ? "Nothing to bill yet"
          : `${moneyExact(notBilledCents, currency)} not billed yet · ${lines(notBilledCount)}`}
      </p>
      {copied && (
        <p role="status" className="crm-billing-note">
          {copied}
        </p>
      )}
      {open.length > 0 && (
        <ul className="crm-billing-list">
          {open.map((w) => (
            <li key={w.id} className="crm-billing-row">
              {editing === w.id ? (
                <WorkForm
                  work={w}
                  rates={[]}
                  currency={currency}
                  label="Edit work line"
                  submit="Save"
                  busy={busy}
                  onSave={async (line) => {
                    const saved = await run(() =>
                      crmApi(`work/${w.id}`, line, "PATCH"),
                    );
                    if (saved) setEditing(null);
                    return saved;
                  }}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <>
                  <span className="crm-billing-date">
                    {dateLabel(w.worked_on)}
                  </span>
                  <span className="crm-billing-grow" id={`${uid}-${w.id}`}>
                    {w.description}
                    {w.rate_name && w.quantity && (
                      <small>{`${w.rate_name} × ${Number(w.quantity)}`}</small>
                    )}
                    {w.copied_at && <small>Copied for Wave</small>}
                  </span>
                  <span className="crm-billing-amount">
                    {moneyExact(w.amount_cents, w.currency)}
                  </span>
                  <span className="crm-billing-actions">
                    <button
                      type="button"
                      className={buttonClass("link")}
                      disabled={busy}
                      aria-describedby={`${uid}-${w.id}`}
                      onClick={() => setEditing(w.id)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={buttonClass("link")}
                      disabled={busy}
                      aria-describedby={`${uid}-${w.id}`}
                      onClick={() =>
                        void run(() => crmApi(`work/${w.id}`, undefined, "DELETE"))
                      }
                    >
                      Delete
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <WorkForm
        rates={billing.rates}
        currency={currency}
        label="Add work"
        submit="Add work"
        busy={busy}
        onSave={(line) =>
          run(() => crmApi(`deals/${dealId}/work`, line))
        }
      />
      <ResourceError message={error} />
      {billed.length > 0 && (
        <>
          <p className="crm-billing-subhead">Already billed</p>
          <ul className="crm-billing-list crm-billing-done">
            {billed.map((w) => (
              <li key={w.id} className="crm-billing-row">
                <span className="crm-billing-date">
                  {dateLabel(w.worked_on)}
                </span>
                <span className="crm-billing-grow">{w.description}</span>
                <span className="crm-billing-amount">
                  {moneyExact(w.amount_cents, w.currency)}
                </span>
                <small>
                  {invoiceNumber(w)
                    ? `Billed on #${invoiceNumber(w)}`
                    : "Billed on an invoice"}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
