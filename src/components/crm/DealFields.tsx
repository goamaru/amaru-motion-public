"use client";
import { useId } from "react";
import {
  CURRENCIES,
  DEAL_FIELDS,
  PRICING,
  checkSentence,
  stageLabel,
  type DealFieldKey,
} from "@/lib/crm/fields";
import type { Deal, Stage } from "@/lib/crm/types";
import { dollarsText, scaled } from "./billing/Rates";
import type { UiRecord } from "./types";
import { Field, inputClass, textareaClass } from "./ui/Field";

type Pricing = Deal["pricing"];
type StageChoice = Pick<Stage, "key" | "label" | "kind">;

/** A deal's box from the CRM's field list. */
export const dealField = (key: DealFieldKey) =>
  DEAL_FIELDS.find((field) => field.key === key)!;
/** What to fix, as the field list says it: "Check Currency: use three
 *  letters, like USD." */
const check = (key: DealFieldKey) => checkSentence(dealField(key));

/** A deal's boxes as typed. */
export interface DealValues {
  pricing: Pricing;
  /** Null: named for you (the form's `defaultName`) until a name is typed. */
  name: string | null;
  /** Null: the first open stage. */
  stage: string | null;
  /** The Value as typed, like a rate: "4500" or "$4,500". */
  value: string;
  currency: string;
  next_step: string;
  notes: string;
}
/** What the boxes start with: the deal's own, or for a new one, One amount in
 *  USD in the first open stage, named for you. */
export function dealValues(record?: UiRecord): DealValues {
  return {
    pricing: record?.pricing ?? "fixed",
    name: record ? record.name : null,
    stage: record?.stage ?? null,
    value:
      record?.value_cents == null
        ? ""
        : dollarsText(Number(record.value_cents)),
    currency: record?.currency ?? "USD",
    next_step: record?.next_step ?? "",
    notes: record?.notes ?? "",
  };
}

/** What Stage offers, as DEAL_SURFACES says: every stage, in board order,
 *  however the deal is priced, as a new deal can start in any of them (D34)
 *  and a hand can move one to any. "any", editing, also keeps the deal's own
 *  and the one picked under their codes once Settings no longer has them, so
 *  Save sends the one picked, which the CRM refuses, rather than move the
 *  deal to another. Then the stage chosen: the one picked while it's on
 *  offer, else the first open stage, where the server starts a deal sent
 *  without one. */
export function dealStages(
  values: DealValues,
  stages: readonly StageChoice[],
  mode: "start" | "any",
  current?: string,
) {
  const offered: Array<Pick<Stage, "key" | "label">> = [...stages];
  for (const key of [current, mode === "any" ? values.stage : null])
    if (key && !offered.some((s) => s.key === key))
      offered.push({ key, label: stageLabel(stages, key) });
  const chosen =
    values.stage && offered.some((s) => s.key === values.stage)
      ? values.stage
      : ((stages.find((s) => s.kind === "open") ?? offered[0])?.key ?? "");
  return { offered, chosen };
}

/** The boxes Save waits on: a Value that can't be read as an amount, or a
 *  currency that isn't three letters. */
export function dealProblems(values: DealValues): DealFieldKey[] {
  const problems: DealFieldKey[] = [];
  if (
    values.pricing === "fixed" &&
    values.value.trim() &&
    scaled(values.value) === null
  )
    problems.push("value_cents");
  if (!/^[a-z]{3}$/i.test(values.currency.trim())) problems.push("currency");
  return problems;
}

/** What the boxes send, the same from Add deal, Edit deal and the email's
 *  card. One amount sends the Value. Ongoing hides it: a new deal says it has
 *  none, and an edit leaves it alone, because the server turns the Value a
 *  deal has into its first rate and refuses a new one on a deal that is
 *  already ongoing. Pricing goes only when a new deal is ongoing or an edit
 *  changes it, so a deal that stays as it is sends nothing extra. A new deal
 *  sends its stage once the stages are known; without it the server starts
 *  the deal in the first open stage, as the box would. An edit sends the stage
 *  only when it changes, and the server moves the deal there as a hand move.
 *  Editing, `record` is the deal as the form opened on it, so a change made
 *  elsewhere since isn't undone. */
export function dealInput(
  values: DealValues,
  { name, stage, record }: { name: string; stage: string; record?: UiRecord },
) {
  const value =
    values.pricing === "fixed"
      ? {
          value_cents: values.value.trim() ? scaled(values.value) : null,
        }
      : record
        ? {}
        : { value_cents: null };
  const moved = record
    ? record.stage && stage && stage !== record.stage
    : !!stage;
  return {
    name: name.trim(),
    ...(values.pricing === (record?.pricing ?? "fixed")
      ? {}
      : { pricing: values.pricing }),
    ...value,
    ...(moved ? { stage } : {}),
    currency: values.currency,
    next_step: values.next_step || null,
    notes: values.notes,
  };
}

/**
 * A deal's own boxes, in the field list's order: How it's priced, Deal name,
 * Stage, Value, Currency, Next step and Notes. Add deal, Edit deal and the
 * New deal on an email's Add to pipeline card each show them below their own
 * Company and People, in a form grid.
 */
export function DealFields({
  values,
  onChange,
  defaultName = "",
  stages,
  mode,
  current,
  refused = [],
}: {
  values: DealValues;
  onChange: (values: DealValues) => void;
  /** The name shown until one is typed. */
  defaultName?: string;
  /** Settings' stages, in board order; none until they load. */
  stages: readonly StageChoice[];
  mode: "start" | "any";
  /** Editing, the stage the deal was in as the form opened. */
  current?: string;
  /** The boxes the server refused at the last Save, by key: outlined, as a
   *  box Save waits on is, while the form's message says what to fix. */
  refused?: ReadonlyArray<string>;
}) {
  const id = useId();
  const { offered, chosen } = dealStages(values, stages, mode, current);
  const problems = dealProblems(values);
  const invalid = (key: DealFieldKey) =>
    problems.includes(key) || refused.includes(key);
  // A code that isn't on the short list, MXN say, shows under Other.
  const other = !(CURRENCIES as readonly string[]).includes(values.currency);
  const set = (change: Partial<DealValues>) =>
    onChange({ ...values, ...change });
  const box = (key: "name" | "next_step", className?: string) => (
    <Field
      label={dealField(key).label}
      htmlFor={`${id}-${key}`}
      className={className}
    >
      <input
        id={`${id}-${key}`}
        className={inputClass}
        type="text"
        aria-invalid={invalid(key)}
        value={key === "name" ? (values.name ?? defaultName) : values[key]}
        onChange={(e) => onChange({ ...values, [key]: e.target.value })}
      />
    </Field>
  );
  return (
    <>
      {/* First, since it decides whether Value shows. */}
      <fieldset className="col-span-full min-w-0">
        <legend className="text-xs font-medium text-text-muted">
          {dealField("pricing").label}
        </legend>
        <div className="mt-1.5 flex flex-wrap gap-x-6 gap-y-2">
          {PRICING.map((choice) => (
            <label key={choice.value} className="crm-check">
              <input
                type="radio"
                name={`${id}-pricing`}
                checked={values.pricing === choice.value}
                onChange={() => set({ pricing: choice.value })}
              />
              <span className="text-sm text-text">{choice.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {box("name")}
      <Field label={dealField("stage").label} htmlFor={`${id}-stage`}>
        <select
          id={`${id}-stage`}
          className={inputClass}
          value={chosen}
          disabled={!offered.length}
          aria-invalid={invalid("stage")}
          onChange={(e) => set({ stage: e.target.value })}
        >
          {offered.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      </Field>
      {values.pricing === "fixed" ? (
        <Field
          label={dealField("value_cents").label}
          htmlFor={`${id}-value`}
          hint={
            problems.includes("value_cents") ? check("value_cents") : undefined
          }
        >
          <input
            id={`${id}-value`}
            className={inputClass}
            inputMode="decimal"
            placeholder="4500"
            aria-invalid={invalid("value_cents")}
            value={values.value}
            onChange={(e) => set({ value: e.target.value })}
          />
        </Field>
      ) : (
        <p className="crm-deal-rates">{dealField("value_cents").hint}</p>
      )}
      <Field
        label={dealField("currency").label}
        htmlFor={`${id}-currency`}
        hint={problems.includes("currency") ? check("currency") : undefined}
      >
        <div className="crm-currency">
          <select
            id={`${id}-currency`}
            className={inputClass}
            value={other ? "other" : values.currency}
            // Under Other, its own box is the one to fix.
            aria-invalid={invalid("currency") && !other}
            onChange={(e) =>
              set({
                currency: e.target.value === "other" ? "" : e.target.value,
              })
            }
          >
            {CURRENCIES.map((code) => (
              <option key={code}>{code}</option>
            ))}
            <option value="other">Other</option>
          </select>
          {other && (
            <input
              aria-label="Three-letter code"
              className={inputClass}
              placeholder="MXN"
              aria-invalid={invalid("currency")}
              value={values.currency}
              onChange={(e) => set({ currency: e.target.value })}
            />
          )}
        </div>
      </Field>
      {/* A row of its own, as Notes has: a next step reads as a sentence. */}
      {box("next_step", "col-span-full")}
      <Field label={dealField("notes").label} htmlFor={`${id}-notes`}>
        <textarea
          id={`${id}-notes`}
          className={textareaClass}
          aria-invalid={invalid("notes")}
          value={values.notes}
          onChange={(e) => set({ notes: e.target.value })}
        />
      </Field>
    </>
  );
}
