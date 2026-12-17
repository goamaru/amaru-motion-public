"use client";
import { useState } from "react";
import type { RecordKind } from "@/lib/crm/store/records";
import type { Page } from "@/lib/crm/types";
import type { UiRecord } from "./types";
import { crmApi, openCrmEmail } from "./api";
import { useCrm, useCrmResource, ResourceError } from "./CrmProvider";
import { Modal, CancelButton, useUnsaved } from "./ui/Overlay";
import { Field, inputClass, textareaClass, buttonClass } from "./ui/Field";
import { RecordPicker } from "./RecordPicker";
export function LogForm({
  kind,
  record,
  onClose,
}: {
  kind: RecordKind;
  record: UiRecord;
  onClose: () => void;
}) {
  const crm = useCrm();
  const [person, setPerson] = useState(kind === "people" ? record.id : ""),
    [type, setType] = useState("note"),
    [body, setBody] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const unsaved = useUnsaved(person, type, body);
  return (
    <Modal
      title={`Log activity · ${record.name}`}
      onClose={onClose}
      unsaved={unsaved}
      footer={
        <>
          <CancelButton />
          <button
            className={buttonClass("primary")}
            disabled={busy || !body.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                await crmApi("activity", {
                  kind: type,
                  body_text: body,
                  person_ids: person ? [person] : [],
                  ...(kind === "deals" ? { deal_id: record.id } : {}),
                  ...(kind === "companies" ? { company_id: record.id } : {}),
                });
                crm.invalidate();
                onClose();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Save activity
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Activity type" htmlFor="activity-kind">
          <select
            id="activity-kind"
            className={inputClass}
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            {["note", "call", "meeting", "text", "other"].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </Field>
        {kind !== "people" && (
          <RecordPicker
            kind="people"
            label="Person (optional)"
            value={person}
            onChange={setPerson}
            companyId={
              kind === "companies"
                ? record.id
                : (record.company_id ?? undefined)
            }
          />
        )}
        <Field label="What happened?" htmlFor="activity-note">
          <textarea
            id="activity-note"
            className={textareaClass}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>
        <ResourceError message={error} />
      </div>
    </Modal>
  );
}
export function EmailRecord({
  kind,
  record,
  onClose,
}: {
  kind: RecordKind;
  record: UiRecord;
  onClose: () => void;
}) {
  const { close, notify } = useCrm();
  const [selected, setSelected] = useState<string[]>(
      kind === "people" ? [record.id] : [],
    ),
    [cursor, setCursor] = useState<string | null>(null),
    [emailMap, setEmailMap] = useState<Record<string, string>>({}),
    [templateId, setTemplateId] = useState(""),
    [error, setError] = useState("");
  const page = useCrmResource<Page<UiRecord>>(
      kind === "people"
        ? null
        : `records/people?${kind === "companies" ? "companyId" : "dealId"}=${record.id}${cursor ? `&cursor=${cursor}` : ""}`,
    ),
    templates =
      useCrmResource<Array<{ id: string; name: string }>>("templates");
  const people = kind === "people" ? [record] : (page.data?.items ?? []);
  async function compose() {
    try {
      let subject = "",
        body = "",
        to = "";
      if (templateId) {
        if (selected.length !== 1)
          throw new Error(
            "Choose one recipient when using a personal template.",
          );
        const filled = await crmApi<{
          to: string;
          subject: string;
          body: string;
          missing: string[];
        }>(`templates/${templateId}/render`, {
          person_id: selected[0],
          ...(kind === "deals" ? { deal_id: record.id } : {}),
        });
        if (filled.missing.length)
          throw new Error(
            `Fill these CRM fields first: ${filled.missing.join(", ")}.`,
          );
        ({ to, subject, body } = filled);
      } else {
        const records = await Promise.all(
          selected.map((id) => crmApi<UiRecord>(`records/people/${id}`)),
        );
        to = records
          .map(
            (p) =>
              emailMap[p.id] ||
              p.identities?.find((i) => i.kind === "email")?.value,
          )
          .filter(Boolean)
          .join(", ");
      }
      if (!to)
        throw new Error("Add an email identity to the selected person first.");
      openCrmEmail({ to, subject, body });
      onClose();
      close();
      notify("Composer opened. Add your notes before asking AI to write.");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Modal
      title={`Email · ${record.name}`}
      onClose={onClose}
      footer={
        <>
          <CancelButton />
          <button
            className={buttonClass("primary")}
            disabled={!selected.length}
            onClick={() => void compose()}
          >
            Open composer
          </button>
        </>
      }
    >
      <p className="crm-muted">
        Choose recipients. You will review and send from Motion’s composer.
      </p>
      {people.map((p) => (
        <div key={p.id} className="crm-recipient">
          <label>
            <input
              type="checkbox"
              checked={selected.includes(p.id)}
              onChange={(e) =>
                setSelected((ids) =>
                  e.target.checked
                    ? [...ids, p.id]
                    : ids.filter((i) => i !== p.id),
                )
              }
            />
            {p.name}
          </label>
          <select
            aria-label={`Email for ${p.name}`}
            className={inputClass}
            value={
              emailMap[p.id] ??
              p.identities?.find((i) => i.kind === "email")?.value ??
              ""
            }
            onChange={(e) =>
              setEmailMap((m) => ({ ...m, [p.id]: e.target.value }))
            }
          >
            {p.identities
              ?.filter((i) => i.kind === "email")
              .map((i) => (
                <option key={i.value}>{i.value}</option>
              ))}
          </select>
        </div>
      ))}
      {page.data?.nextCursor && (
        <button
          className={buttonClass("link")}
          onClick={() => setCursor(page.data!.nextCursor)}
        >
          Next people ({page.data.total} total)
        </button>
      )}
      <Field label="Template (optional)" htmlFor="crm-email-template">
        <select
          id="crm-email-template"
          className={inputClass}
          value={templateId}
          onChange={(e) => setTemplateId(e.target.value)}
        >
          <option value="">Start from your notes</option>
          {templates.data?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </Field>
      <ResourceError message={error || page.error} />
    </Modal>
  );
}
/** Each kind of identity in the user's words: its name in menus and lists,
 *  and what its box asks for. */
export const identityKinds: Record<string, { name: string; box: string }> = {
  email: { name: "Email", box: "Email address" },
  linkedin: { name: "LinkedIn", box: "LinkedIn profile" },
  phone: { name: "Phone", box: "Phone number" },
};
export function AddIdentity({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const crm = useCrm();
  const [kind, setKind] = useState("email"),
    [value, setValue] = useState(""),
    [error, setError] = useState("");
  return (
    <Modal
      title="Add known identity"
      onClose={onClose}
      unsaved={useUnsaved(kind, value)}
      footer={
        <>
          <CancelButton />
          <button
            className={buttonClass("primary")}
            onClick={async () => {
              try {
                await crmApi(`identity/${id}`, { kind, value });
                crm.invalidate();
                onClose();
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Add
          </button>
        </>
      }
    >
      <label>
        Type
        <select
          className={inputClass}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          {Object.entries(identityKinds).map(([k, words]) => (
            <option key={k} value={k}>
              {words.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {identityKinds[kind].box}
        <input
          className={inputClass}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <ResourceError message={error} />
    </Modal>
  );
}
