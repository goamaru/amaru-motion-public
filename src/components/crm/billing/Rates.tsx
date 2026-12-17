"use client";
import { useId, useState } from "react";
import type { DealRate } from "@/lib/crm/types";
import { crmApi } from "../api";
import { ResourceError } from "../CrmProvider";
import { moneyExact } from "../ui/Badges";
import { buttonClass, inputClass } from "../ui/Field";
import type { Act } from "./DealBilling";

const UNITS: Record<DealRate["unit"], string> = {
  hour: "per hour",
  session: "per session",
  client: "per client",
  flat: "flat",
};
type RateFields = Pick<DealRate, "name" | "amount_cents" | "unit">;

/**
 * A typed amount or quantity as hundredths, read from the text so no float is
 * involved: "112.5" is 11250 and "$1,150.50" is 115050. Null when it isn't a
 * plain number with at most two decimals. A comma only counts as a thousands
 * separator, so "1,5" is refused rather than read as 15.
 */
export function scaled(text: string): number | null {
  const match = /^\$?(\d{1,3}(?:,\d{3})+|\d{1,12})?(?:\.(\d{1,2}))?$/.exec(
    text.trim(),
  );
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  return (
    Number((match[1] ?? "0").replaceAll(",", "")) * 100 +
    Number((match[2] ?? "").padEnd(2, "0"))
  );
}

/** Whole cents as the amount field shows them: 22500 is "225", 11250 is "112.50". */
export function dollarsText(cents: number): string {
  const rest = cents % 100;
  return rest
    ? `${Math.trunc(cents / 100)}.${String(rest).padStart(2, "0")}`
    : String(cents / 100);
}

export function Rates({
  dealId,
  rates,
  currency,
  act,
  busy,
}: {
  dealId: string;
  rates: DealRate[];
  currency: string;
  act: Act;
  busy: boolean;
}) {
  const uid = useId();
  const [editing, setEditing] = useState<string | null>(null),
    [adding, setAdding] = useState(false),
    [error, setError] = useState(""),
    [formKey, setFormKey] = useState(0);
  async function save(id: string | undefined, rate: RateFields) {
    const message = await act(() =>
      crmApi(`deals/${dealId}/rates`, id ? { id, ...rate } : rate),
    );
    setError(message ?? "");
    if (message !== null) return;
    setEditing(null);
    // A new rate clears its form; changing another leaves a half-typed one be.
    if (!id) {
      setAdding(false);
      setFormKey((n) => n + 1);
    }
  }
  async function remove(id: string) {
    setError(
      (await act(() => crmApi(`rates/${id}`, undefined, "DELETE"))) ?? "",
    );
  }
  return (
    <section className="crm-summary crm-billing">
      <div className="crm-section-heading">
        <h2>Rates</h2>
        {rates.length > 0 && !adding && (
          <button
            type="button"
            className={buttonClass("link")}
            disabled={busy}
            onClick={() => setAdding(true)}
          >
            Add a rate
          </button>
        )}
      </div>
      {rates.length === 0 ? (
        <p className="crm-billing-note">
          No rates yet. Add what you charge and the amount can fill in when you
          add work.
        </p>
      ) : (
        <>
          <ul className="crm-billing-list">
            {rates.map((rate) => (
              <li key={rate.id} className="crm-billing-row">
                {editing === rate.id ? (
                  <RateForm
                    rate={rate}
                    label="Edit rate"
                    submit="Save"
                    busy={busy}
                    onSave={(fields) => save(rate.id, fields)}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <>
                    <span className="crm-billing-grow" id={`${uid}-${rate.id}`}>
                      {`${rate.name} · ${moneyExact(rate.amount_cents, currency)} ${UNITS[rate.unit]}`}
                    </span>
                    <span className="crm-billing-actions">
                      <button
                        type="button"
                        className={buttonClass("link")}
                        disabled={busy}
                        aria-describedby={`${uid}-${rate.id}`}
                        onClick={() => setEditing(rate.id)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className={buttonClass("link")}
                        disabled={busy}
                        aria-describedby={`${uid}-${rate.id}`}
                        onClick={() => void remove(rate.id)}
                      >
                        Remove
                      </button>
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
          <p className="crm-billing-note">
            A change applies to work you add afterwards.
          </p>
        </>
      )}
      {(adding || rates.length === 0) && (
        <RateForm
          key={formKey}
          label="Add rate"
          submit="Add rate"
          busy={busy}
          onSave={(fields) => save(undefined, fields)}
          onCancel={rates.length > 0 ? () => setAdding(false) : undefined}
        />
      )}
      <ResourceError message={error} />
    </section>
  );
}

function RateForm({
  rate,
  label,
  submit,
  busy,
  onSave,
  onCancel,
}: {
  rate?: DealRate;
  label: string;
  submit: string;
  busy: boolean;
  onSave: (fields: RateFields) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(rate?.name ?? ""),
    [amount, setAmount] = useState(rate ? dollarsText(rate.amount_cents) : ""),
    [unit, setUnit] = useState<DealRate["unit"]>(rate?.unit ?? "hour");
  const cents = scaled(amount),
    ready = name.trim() !== "" && cents !== null;
  return (
    <form
      className="crm-billing-form"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy)
          onSave({ name: name.trim(), amount_cents: cents, unit });
      }}
    >
      <label>
        Name
        <input
          className={inputClass}
          value={name}
          maxLength={80}
          placeholder="Coaching"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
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
      <label>
        Charged
        <select
          className={inputClass}
          value={unit}
          onChange={(e) => setUnit(e.target.value as DealRate["unit"])}
        >
          {Object.entries(UNITS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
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
