"use client";
import { useEffect, useRef, useState } from "react";
import type { RecordKind } from "@/lib/crm/store/records";
import type { CrmSettings, Namesake } from "@/lib/crm/types";
import {
  PRIORITY_LABELS,
  RELATIONSHIP_LABELS,
  defaultDealName,
} from "@/lib/crm/fields";
import { crmApi } from "./api";
import { useRefused } from "./useRefused";
import { useCrm, useCrmResource, ResourceError } from "./CrmProvider";
import type { UiRecord } from "./types";
import { Modal, CancelButton, useUnsaved } from "./ui/Overlay";
import { Field, inputClass, textareaClass, buttonClass } from "./ui/Field";
import { CompanyBox, type CompanyChoice } from "./CompanyBox";
import { RecordPicker } from "./RecordPicker";
import { SameNameQuestion } from "./SameNameQuestion";
import {
  DealFields,
  dealField,
  dealInput,
  dealProblems,
  dealStages,
  dealValues,
} from "./DealFields";

/** What saving sends back. Add person also says whether the person was in the
 *  CRM already, and whether Motion had them hidden from People until now. */
type Saved = UiRecord & { matched?: boolean; was_hidden?: boolean };
/** "a", "a and b", "a, b and c". */
const listed = (items: string[]) =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : (items[0] ?? "");
/** The most people a new deal takes, as the server does. */
const MOST_PEOPLE = 20;

/** Someone on a new deal, by name, with Remove. */
function DealPerson({ id, onRemove }: { id: string; onRemove: () => void }) {
  const { data, error } = useCrmResource<UiRecord>(`records/people/${id}`);
  return (
    <li className="flex items-baseline gap-3">
      <span className="text-sm text-text">{data?.name ?? "Loading…"}</span>
      <button
        type="button"
        className={buttonClass("link")}
        aria-label={`Remove ${data?.name ?? "this person"}`}
        onClick={onRemove}
      >
        Remove
      </button>
      <ResourceError message={error} />
    </li>
  );
}

export function RecordForm({
  kind,
  record,
  companyId,
  personId,
  onClose,
  onSaved,
}: {
  kind: RecordKind;
  record?: UiRecord;
  companyId?: string;
  personId?: string;
  onClose: () => void;
  onSaved?: (row: UiRecord) => void;
}) {
  const crm = useCrm();
  // The LinkedIn profile as saved. Edit person changes it in a step of its
  // own; this then holds the new one, so pressing Save again after a later
  // error changes that one, not the one the form opened with.
  const [savedLinkedIn, setSavedLinkedIn] = useState(
    record?.identities?.find((i) => i.kind === "linkedin")?.value ?? "",
  );
  const [form, setForm] = useState({
    name: record?.name ?? "",
    title: record?.title ?? "",
    category: record?.category ?? "",
    priority: record?.priority ?? "",
    relationship: record?.relationship ?? "",
    notes: record?.notes ?? "",
    website: record?.website ?? "",
    description: record?.description ?? "",
    email: "",
    linkedin: savedLinkedIn,
    phone: "",
  });
  const startCompany = record?.company_id ?? companyId;
  const [company, setCompany] = useState<CompanyChoice | null>(
    startCompany ? { id: startCompany } : null,
  );
  // Typing in Company that isn't a pick yet: Save waits rather than drop it.
  const [companyTyped, setCompanyTyped] = useState(false);
  // Who a new deal is with. Opened from a person's record, they're on it.
  const [people, setPeople] = useState(personId ? [personId] : []);
  // A deal's own boxes, which Edit deal and the email's card share.
  const [deal, setDeal] = useState(() => dealValues(record));
  // The deal as Edit opened on it. Its page brings the record up to date
  // under the open form, but the boxes keep what they opened with, so Stage
  // and How it's priced go only when you change them: a move made meanwhile,
  // by the AI or in another tab, stays.
  const [opened] = useState(record);
  const deals = kind === "deals";
  // Its stages, as the Deals list loads them. Until they come, a new deal is
  // saved without one and starts in the first open stage, as the box would.
  const settings = useCrmResource<{ config: CrmSettings }>(
    deals ? "settings" : null,
  );
  const stages = settings.data?.config?.stages ?? [];
  const stageMode = record ? "any" : "start";
  const { chosen: stage } = dealStages(deal, stages, stageMode, opened?.stage);
  // A new deal is named after its company, else its first person, until a
  // name is typed. A company picked here comes with its name.
  const companyNamed = useCrmResource<UiRecord>(
    deals && !record && company && "id" in company && !company.name
      ? `records/companies/${company.id}`
      : null,
  );
  const firstPerson = useCrmResource<UiRecord>(
    deals && !record && people[0] ? `records/people/${people[0]}` : null,
  );
  const dealName =
    deal.name ??
    defaultDealName(
      company && { name: company.name ?? companyNamed.data?.name },
      firstPerson.data ? [firstPerson.data] : [],
    );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  // The boxes Save was refused for, outlined until each is changed.
  const { refused, refuse } = useRefused(deals ? deal : form);
  // Someone else with the name typed, while the form asks whether it's them.
  const [namesake, setNamesake] = useState<Namesake | null>(null);
  // The company Motion has by the name typed, while Add company asks.
  const [inMotion, setInMotion] = useState<{ id: string; name: string } | null>(
    null,
  );
  // What Save found out shows below the boxes, so it scrolls into view.
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (namesake || inMotion || error)
      notice.current?.scrollIntoView?.({ block: "nearest" });
  }, [namesake, inMotion, error]);
  const unsaved = useUnsaved(form, company, people, deal);
  const set = (key: keyof typeof form, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    // Another name or email may be someone else, or a company Motion doesn't
    // have, so Save asks again.
    if (["name", "email", "linkedin", "phone"].includes(key)) {
      setNamesake(null);
      setInMotion(null);
    }
  };
  /** `sameName` answers Add person's question: "new" for someone new, or the
   *  id of the person with the same name. */
  async function save(sameName = "ask") {
    setBusy(true);
    setError("");
    try {
      // The LinkedIn profile goes first: one that's mistyped or on someone
      // else's record stops the save before anything else changes.
      const linkedin = form.linkedin.trim();
      if (record && kind === "people" && linkedin !== savedLinkedIn) {
        const saved = await crmApi<{ value: string | null }>(
          `identity/${record.id}`,
          {
            kind: "linkedin",
            from: savedLinkedIn || null,
            to: linkedin || null,
          },
          "PATCH",
        );
        setSavedLinkedIn(saved.value ?? "");
      }
      // A company typed in Company goes by name with the record's own save,
      // which adds it only if the record saves, or uses one Motion has by
      // that name. So Cancel, or a refused save, leaves no company behind.
      const companyInput =
        company && !("id" in company)
          ? { company: { name: company.name } }
          : { company_id: company?.id ?? null };
      let input: Record<string, unknown> = deals
        ? {
            ...companyInput,
            // A new deal and its people are saved together.
            ...(!record && people.length ? { person_ids: people } : {}),
            ...dealInput(deal, { name: dealName, stage, record: opened }),
          }
        : {
            name: form.name,
            notes: form.notes,
            category: form.category || null,
            priority: form.priority || null,
          };
      if (kind === "companies")
        input = {
          ...input,
          website: form.website
            ? form.website.includes("://")
              ? form.website
              : `https://${form.website}`
            : null,
          description: form.description || null,
        };
      if (kind === "people")
        input = {
          ...input,
          title: form.title || null,
          ...companyInput,
          relationship: form.relationship || null,
        };
      const typed = (["email", "linkedin", "phone"] as const)
        .filter((k) => form[k].trim())
        .map((kind) => ({ kind, value: form[kind].trim() }));
      let row: Saved,
        existing = false;
      if (!record && kind === "people") {
        // One step, with only the boxes filled in: the empty ones stay open,
        // so Motion can fill them in later from email.
        const reply = await crmApi<
          Saved | { status: "same_name"; person: Namesake }
        >(`records/people`, {
          ...Object.fromEntries(
            Object.entries(input).filter(([, v]) => v !== null && v !== ""),
          ),
          identities: typed,
          same_name: sameName,
        });
        if ("status" in reply) {
          setNamesake(reply.person);
          return;
        }
        row = reply;
        // Someone already in the CRM is left as they are, and opened instead.
        existing = !!row.matched;
      } else if (!record && kind === "companies") {
        // When Motion has a company by that name, the answer is that one,
        // and nothing is added until Add anyway.
        const reply = await crmApi<
          Saved | { status: "same_name"; company: { id: string; name: string } }
        >(`records/companies`, { ...input, same_name: sameName });
        if ("status" in reply) {
          setInMotion(reply.company);
          return;
        }
        row = reply;
      } else
        row = await crmApi<UiRecord>(
          `records/${kind}${record ? `/${record.id}` : ""}`,
          input,
          record ? "PATCH" : "POST",
        );
      crm.invalidate();
      if (row.id) onSaved?.(row);
      // "Same person" put the email, LinkedIn or phone typed on them.
      const linked =
        sameName === "ask" || sameName === "new"
          ? ""
          : listed(typed.map((i) => i.value));
      // Their record opens: a deleted one says so, and offers Bring back.
      if (existing)
        crm.notify(
          row.archived_at
            ? `${row.name} was deleted, so nothing was changed. Press Bring back to restore them, then Edit to add what you typed.`
            : linked
              ? row.was_hidden
                ? `${row.name} was already in Motion, hidden from People. They show there now, with ${linked} on their record; press Edit to add what you typed.`
                : `${linked} ${typed.length > 1 ? "are" : "is"} now on ${row.name}'s record. Nothing else was changed; press Edit to add what you typed.`
              : row.was_hidden
                ? `${row.name} was already in Motion, hidden from People. They show there now; press Edit to add what you typed.`
                : `${row.name} is already in your CRM, so nothing was changed. Press Edit to add what you typed.`,
        );
      onClose();
    } catch (e) {
      setError((e as Error).message);
      refuse(e);
    } finally {
      setBusy(false);
    }
  }
  const field = (label: string, key: keyof typeof form, type = "text") => (
    <Field label={label} htmlFor={`crm-field-${key}`}>
      <input
        id={`crm-field-${key}`}
        className={inputClass}
        type={type}
        aria-invalid={refused.includes(key)}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
      />
    </Field>
  );
  return (
    <Modal
      title={`${record ? "Edit" : "Add"} ${kind === "people" ? "person" : kind === "companies" ? "company" : "deal"}`}
      onClose={onClose}
      unsaved={unsaved}
      footer={
        <>
          <CancelButton disabled={busy} />
          <button
            className={buttonClass("primary")}
            disabled={
              busy ||
              !(deals ? dealName : form.name).trim() ||
              companyTyped ||
              (deals &&
                ((!record && !company && !people.length) ||
                  dealProblems(deal).length > 0))
            }
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="crm-form-grid">
        {!deals && field("Name", "name")}
        {kind === "people" && field("Title", "title")}
        {kind !== "companies" && (
          <CompanyBox
            label={deals ? dealField("company_id").label : "Company"}
            value={company}
            onChange={setCompany}
            onTyped={setCompanyTyped}
            hint={deals ? dealField("company_id").hint : undefined}
          />
        )}
        {/* Editing, people stay on the deal's page: Link person, and Remove
            with its question (D31). */}
        {deals && !record && (
          <fieldset className="col-span-full min-w-0">
            <legend className="text-xs font-medium text-text-muted">
              {dealField("person_ids").label}
            </legend>
            {people.length > 0 && (
              <ul className="mt-1.5 grid gap-1.5">
                {people.map((id) => (
                  <DealPerson
                    key={id}
                    id={id}
                    onRemove={() =>
                      setPeople((list) => list.filter((p) => p !== id))
                    }
                  />
                ))}
              </ul>
            )}
            {people.length < MOST_PEOPLE && (
              <div className="mt-2">
                <RecordPicker
                  kind="people"
                  label="Add a person"
                  value=""
                  onChange={(id) =>
                    setPeople((list) =>
                      !id || list.includes(id) ? list : [...list, id],
                    )
                  }
                  includeHidden
                />
              </div>
            )}
          </fieldset>
        )}
        {kind === "people" && !record && field("Email", "email", "email")}
        {kind === "people" && field("LinkedIn profile", "linkedin")}
        {kind === "people" && !record && field("Phone", "phone")}
        {kind !== "deals" && (
          <>
            {field("Category", "category")}
            <Field label="Priority" htmlFor="crm-priority">
              <select
                id="crm-priority"
                className={inputClass}
                aria-invalid={refused.includes("priority")}
                value={form.priority}
                onChange={(e) => set("priority", e.target.value)}
              >
                <option value="">No priority</option>
                {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {kind === "people" && (
          <Field label="Relationship" htmlFor="crm-relationship">
            <select
              id="crm-relationship"
              className={inputClass}
              aria-invalid={refused.includes("relationship")}
              value={form.relationship}
              onChange={(e) => set("relationship", e.target.value)}
            >
              <option value="">Not set</option>
              {Object.entries(RELATIONSHIP_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {kind === "companies" && (
          <>
            {field("Website", "website")}
            <Field label="What they do" htmlFor="crm-description">
              <textarea
                id="crm-description"
                className={textareaClass}
                aria-invalid={refused.includes("description")}
                value={form.description}
                onChange={(e) => set("description", e.target.value)}
              />
            </Field>
          </>
        )}
        {deals ? (
          <DealFields
            values={deal}
            onChange={setDeal}
            defaultName={dealName}
            stages={stages}
            mode={stageMode}
            current={opened?.stage}
            refused={refused}
          />
        ) : (
          <Field label="Notes" htmlFor="crm-notes">
            <textarea
              id="crm-notes"
              className={textareaClass}
              aria-invalid={refused.includes("notes")}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
            />
          </Field>
        )}
      </div>
      <div ref={notice}>
        {namesake && (
          <SameNameQuestion
            person={namesake}
            busy={busy}
            onAnswer={(answer) => void save(answer)}
          />
        )}
        {inMotion && (
          <>
            <ResourceError message={`${inMotion.name} is already in Motion.`} />
            <div className="flex flex-wrap gap-2">
              <button
                className={buttonClass()}
                disabled={busy}
                onClick={() => {
                  crm.open({ kind: "companies", id: inMotion.id });
                  onClose();
                }}
              >
                Open it
              </button>
              <button
                className={buttonClass()}
                disabled={busy}
                onClick={() => void save("new")}
              >
                Add anyway
              </button>
            </div>
          </>
        )}
        <ResourceError message={error} />
      </div>
    </Modal>
  );
}
