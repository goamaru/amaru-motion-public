"use client";
import { useState } from "react";
import type { DealRate, DealWork } from "@/lib/crm/types";
import { dayInNewYork } from "@/lib/crm/dates";
import { moneyExact } from "../ui/Badges";
import { buttonClass, inputClass } from "../ui/Field";
import { dollarsText, scaled } from "./Rates";

type Line = Pick<DealWork, "worked_on" | "description" | "amount_cents"> & {
  rate_name?: string;
  quantity?: number;
};

/**
 * The fields of a work line: new when `work` is missing, else that line being
 * changed. Quick fill (a rate and a quantity) only offers itself for a new
 * line, and only when the deal has rates.
 */
export function WorkForm({
  work,
  rates,
  currency,
  label,
  submit,
  busy,
  onSave,
  onCancel,
}: {
  work?: DealWork;
  rates: DealRate[];
  currency: string;
  label: string;
  submit: string;
  busy: boolean;
  onSave: (line: Line) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [date, setDate] = useState(() => work?.worked_on ?? dayInNewYork()),
    [what, setWhat] = useState(work?.description ?? ""),
    [amount, setAmount] = useState(work ? dollarsText(work.amount_cents) : ""),
    [rateId, setRateId] = useState(""),
    [quantity, setQuantity] = useState("");
  const cents = scaled(amount),
    rate = rates.find((r) => r.id === rateId),
    hundredths = scaled(quantity),
    ready = date !== "" && what.trim() !== "" && cents !== null;
  // The rate times the quantity, in whole cents; the amount can still be typed over.
  function quickFill(next: DealRate | undefined, nextQuantity: string) {
    const count = scaled(nextQuantity);
    if (next && count)
      setAmount(dollarsText(Math.round((next.amount_cents * count) / 100)));
  }
  async function submitLine() {
    if (!ready || busy) return;
    const saved = await onSave({
      worked_on: date,
      description: what.trim(),
      amount_cents: cents,
      ...(rate && hundredths
        ? { rate_name: rate.name, quantity: hundredths / 100 }
        : {}),
    });
    if (saved && !work) {
      setWhat("");
      setAmount("");
      setRateId("");
      setQuantity("");
    }
  }
  return (
    <form
      className="crm-billing-form"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        void submitLine();
      }}
    >
      <label>
        Date
        <input
          type="date"
          className={inputClass}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
      <label className="crm-billing-wide">
        What it was
        <input
          className={inputClass}
          value={what}
          maxLength={500}
          placeholder="Coaching, J. Smith, 1 hr"
          onChange={(e) => setWhat(e.target.value)}
        />
      </label>
      {rates.length > 0 && (
        <>
          <label>
            Rate
            <select
              className={inputClass}
              value={rateId}
              onChange={(e) => {
                const next = rates.find((r) => r.id === e.target.value);
                // A chosen rate starts at one of it.
                const count = next ? quantity || "1" : "";
                setRateId(e.target.value);
                setQuantity(count);
                quickFill(next, count);
              }}
            >
              <option value="">No rate</option>
              {rates.map((r) => (
                <option key={r.id} value={r.id}>
                  {`${r.name} (${moneyExact(r.amount_cents, currency)} ${r.unit === "flat" ? "flat" : `per ${r.unit}`})`}
                </option>
              ))}
            </select>
          </label>
          <label>
            Quantity
            <input
              className={inputClass}
              inputMode="decimal"
              value={quantity}
              placeholder="1"
              aria-invalid={quantity !== "" && hundredths === null}
              onChange={(e) => {
                setQuantity(e.target.value);
                quickFill(rate, e.target.value);
              }}
            />
          </label>
        </>
      )}
      <label>
        Amount
        <input
          className={inputClass}
          inputMode="decimal"
          value={amount}
          placeholder="150"
          aria-invalid={amount !== "" && cents === null}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <div className="crm-billing-actions">
        <button
          type="submit"
          className={buttonClass("primary")}
          disabled={busy || !ready}
        >
          {submit}
        </button>
        {onCancel && (
          <button type="button" className={buttonClass()} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
