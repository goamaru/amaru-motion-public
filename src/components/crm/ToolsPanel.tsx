"use client";
import { useState } from "react";
import { crmApi } from "./api";
import {
  useCrm,
  useCrmResource,
  ResourceError,
  RecordLink,
} from "./CrmProvider";
import { buttonClass, inputClass, textareaClass } from "./ui/Field";
import { Modal, CancelButton, useUnsaved } from "./ui/Overlay";
import { RecordPicker } from "./RecordPicker";
import { dateLabel } from "./ui/Badges";
import type { UiRecord } from "./types";
import { withoutUnseenDates } from "@/lib/crm/fields";
interface Template {
  id: string;
  name: string;
  subject: string;
  body: string;
}
export function TemplatesPanel() {
  const { data, error } = useCrmResource<Template[]>("templates"),
    [editing, setEditing] = useState<Template | "new" | null>(null);
  return (
    <section className="crm-settings-section">
      <div className="crm-section-heading">
        <h2>Email templates</h2>
        <button className={buttonClass()} onClick={() => setEditing("new")}>
          Add template
        </button>
      </div>
      <p>Fill a template from CRM fields when you choose Email on a record.</p>
      {data?.map((t) => (
        <div key={t.id} className="crm-related-row">
          <strong>{t.name}</strong>
          <small>{t.subject}</small>
          <button className={buttonClass("link")} onClick={() => setEditing(t)}>
            Edit
          </button>
        </div>
      ))}
      <ResourceError message={error} />
      {editing && (
        <TemplateForm
          key={typeof editing === "string" ? editing : editing.id}
          initial={typeof editing === "string" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}
function TemplateForm({
  initial,
  onClose,
}: {
  initial?: Template;
  onClose: () => void;
}) {
  const crm = useCrm(),
    [name, setName] = useState(initial?.name ?? ""),
    [subject, setSubject] = useState(initial?.subject ?? ""),
    [body, setBody] = useState(initial?.body ?? ""),
    [error, setError] = useState("");
  return (
    <Modal
      title={initial ? "Edit template" : "New template"}
      onClose={onClose}
      unsaved={useUnsaved(name, subject, body)}
      footer={
        <>
          <CancelButton />
          <button
            className={buttonClass("primary")}
            disabled={!name.trim()}
            onClick={async () => {
              try {
                await crmApi(`templates${initial ? `/${initial.id}` : ""}`, {
                  name,
                  subject,
                  body,
                });
                crm.invalidate();
                onClose();
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Save template
          </button>
        </>
      }
    >
      <label>
        Name
        <input
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        Subject
        <input
          className={inputClass}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </label>
      <label>
        Body
        <textarea
          className={textareaClass}
          rows={8}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <p className="crm-muted">
        Fields:{" "}
        {
          "{{first_name}}, {{name}}, {{title}}, {{company}}, {{deal}}, {{next_step}}, {{your_name}}"
        }
      </p>
      <ResourceError message={error} />
    </Modal>
  );
}
export function MergePanel() {
  const { data, error } = useCrmResource<{
      people: Array<{ name: string; records: UiRecord[] }>;
      companies: Array<{ name: string; records: UiRecord[] }>;
    }>("duplicates"),
    [open, setOpen] = useState(false);
  return (
    <section className="crm-settings-section">
      <div className="crm-section-heading">
        <h2>Merge duplicates</h2>
        <button className={buttonClass()} onClick={() => setOpen(true)}>
          Choose two records
        </button>
      </div>
      <p>
        Select the record to keep and review conflicting fields. Activities and
        identities move together; the old record is archived.
      </p>
      {data &&
        [
          ...data.people.map((g) => ({ ...g, kind: "people" as const })),
          ...data.companies.map((g) => ({ ...g, kind: "companies" as const })),
        ].map((g) => (
          <p key={`${g.kind}:${g.name}`}>
            Possible duplicate:{" "}
            {g.records.map((record, i) => (
              <span key={record.id}>
                {i ? " · " : ""}
                <RecordLink kind={g.kind} id={record.id}>
                  {record.name}
                </RecordLink>
              </span>
            ))}
          </p>
        ))}
      <ResourceError message={error} />
      {open && <MergeForm onClose={() => setOpen(false)} />}
    </section>
  );
}
function MergeForm({ onClose }: { onClose: () => void }) {
  const crm = useCrm(),
    [kind, setKind] = useState<"people" | "companies">("people"),
    [keep, setKeep] = useState(""),
    [remove, setRemove] = useState(""),
    [take, setTake] = useState<string[]>([]),
    [error, setError] = useState("");
  const kept = useCrmResource<UiRecord>(
      keep ? `records/${kind}/${keep}` : null,
    ),
    removed = useCrmResource<UiRecord>(
      remove ? `records/${kind}/${remove}` : null,
    );
  const fields =
    kind === "people"
      ? ["name", "title", "company_id", "category", "priority", "relationship"]
      : ["name", "category", "priority", "website", "description"];
  return (
    <Modal
      wide
      title="Review merge"
      onClose={onClose}
      footer={
        <>
          <CancelButton />
          <button
            className={buttonClass("primary")}
            disabled={!keep || !remove || keep === remove}
            onClick={async () => {
              try {
                await crmApi("merge", {
                  kind,
                  keep_id: keep,
                  remove_id: remove,
                  take_from_removed: take,
                });
                crm.invalidate();
                onClose();
                crm.open({ kind, id: keep });
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Merge into kept record
          </button>
        </>
      }
    >
      <label>
        Record type
        <select
          className={inputClass}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as "people" | "companies");
            setKeep("");
            setRemove("");
            setTake([]);
          }}
        >
          <option value="people">People</option>
          <option value="companies">Companies</option>
        </select>
      </label>
      <div className="crm-form-grid">
        <RecordPicker
          kind={kind}
          label="Keep this record"
          value={keep}
          onChange={setKeep}
        />
        <RecordPicker
          kind={kind}
          label="Merge this record into it"
          value={remove}
          onChange={setRemove}
        />
      </div>
      {kept.data && removed.data && (
        <table className="crm-table">
          <thead>
            <tr>
              <th>Field</th>
              <th>Keep</th>
              <th>Use other value instead</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field) => (
              <tr key={field}>
                <td>{field.replaceAll("_", " ")}</td>
                <td>{String(kept.data![field as keyof UiRecord] ?? "—")}</td>
                <td>
                  <label>
                    <input
                      type="checkbox"
                      checked={take.includes(field)}
                      onChange={(e) =>
                        setTake((all) =>
                          e.target.checked
                            ? [...all, field]
                            : all.filter((f) => f !== field),
                        )
                      }
                    />
                    {String(removed.data![field as keyof UiRecord] ?? "—")}
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="crm-muted">
        Notes are combined. All identities and linked activity are retained.
      </p>
      <ResourceError message={error} />
    </Modal>
  );
}
export function MeetingsPanel() {
  const crm = useCrm(),
    { data, error } = useCrmResource<
      Array<{
        id: string;
        title: string;
        starts_at: string;
        prep_summary: string | null;
      }>
    >("meetings"),
    [busy, setBusy] = useState("");
  return (
    <section className="crm-settings-section">
      <h2>Meeting preparation</h2>
      <p>Prepare from saved CRM facts before an upcoming meeting.</p>
      {data?.length === 0 && (
        <p className="crm-muted">
          Eligible meetings appear here after Calendar sync.
        </p>
      )}
      {data?.map((m) => (
        <article className="crm-meeting-prep" key={m.id}>
          <strong>{m.title}</strong>
          <small>{dateLabel(m.starts_at)}</small>
          <button
            className={buttonClass("link")}
            disabled={!!busy}
            onClick={async () => {
              setBusy(m.id);
              try {
                await crmApi(`meetings/${m.id}/prep`, {});
                crm.invalidate();
              } catch (e) {
                crm.notify((e as Error).message);
              } finally {
                setBusy("");
              }
            }}
          >
            {busy === m.id ? "Preparing…" : "Prepare meeting"}
          </button>
          {m.prep_summary && (
            <p className="crm-source-text">{m.prep_summary}</p>
          )}
        </article>
      ))}
      <ResourceError message={error} />
    </section>
  );
}
export function JobsPanel() {
  const crm = useCrm(),
    { data, error } = useCrmResource<
      Array<{
        id: string;
        kind: string;
        status: string;
        input: Record<string, unknown>;
        result_refs: unknown;
        error_code: string | null;
        created_at: string;
      }>
    >("jobs"),
    [busy, setBusy] = useState("");
  async function decide(id: string, approve: boolean) {
    setBusy(id);
    try {
      await crmApi(`jobs/${id}`, { approve });
      crm.invalidate();
      crm.notify(
        approve ? "CRM change committed." : "Pending change dismissed.",
      );
    } catch (e) {
      crm.notify((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  return (
    <section className="crm-settings-section">
      <h2>KITT actions & background work</h2>
      <p>
        KITT can read your pipeline and prepare changes. Review the exact fields
        here before committing an internal change.
      </p>
      {data?.length === 0 && <p className="crm-muted">No CRM actions yet.</p>}
      {data?.map((job) => (
        <article key={job.id} className="crm-job">
          <div className="crm-section-heading">
            <strong>{job.kind.replaceAll("_", " ")}</strong>
            <span className="crm-badge">{job.status.replaceAll("_", " ")}</span>
          </div>
          {job.status === "needs_review" ? (
            <>
              <p>{String(job.input.reason ?? "")}</p>
              <pre>{JSON.stringify(job.input, null, 2)}</pre>
              <div className="crm-toolbar">
                <button
                  className={buttonClass("primary")}
                  disabled={!!busy}
                  onClick={() => void decide(job.id, true)}
                >
                  Approve this change
                </button>
                <button
                  className={buttonClass()}
                  disabled={!!busy}
                  onClick={() => void decide(job.id, false)}
                >
                  Dismiss
                </button>
              </div>
            </>
          ) : (
            <details>
              <summary>{dateLabel(job.created_at)} · View result</summary>
              {/* What the change saved; a deal shows without its unseen
                  dates. */}
              <pre>
                {JSON.stringify(job.result_refs, withoutUnseenDates, 2)}
              </pre>
              {job.error_code && (
                <p className="crm-error">
                  {job.error_code} · will retry while enabled
                </p>
              )}
            </details>
          )}
        </article>
      ))}
      <ResourceError message={error} />
    </section>
  );
}
export function FirefliesPanel() {
  const crm = useCrm(),
    [load, setLoad] = useState(false),
    [selected, setSelected] = useState(""),
    [person, setPerson] = useState(""),
    [deal, setDeal] = useState(""),
    [error, setError] = useState("");
  const resource = useCrmResource<
    Array<{
      id: string;
      title: string;
      summary: string | null;
      date: string | null;
    }>
  >(load ? "fireflies" : null);
  return (
    <section className="crm-settings-section">
      <h2>Fireflies meeting notes</h2>
      <p>
        Attach an existing Fireflies summary and action items to a person or
        deal. Reimporting the same meeting updates its note.
      </p>
      {!load ? (
        <button className={buttonClass()} onClick={() => setLoad(true)}>
          Load recent Fireflies meetings
        </button>
      ) : (
        <>
          <label>
            Meeting
            <select
              className={inputClass}
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Choose a meeting</option>
              {resource.data?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title} · {dateLabel(m.date)}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <p className="crm-source-text">
              {resource.data?.find((m) => m.id === selected)?.summary}
            </p>
          )}
          <div className="crm-form-grid">
            <RecordPicker
              kind="people"
              label="Person"
              value={person}
              onChange={setPerson}
            />
            <RecordPicker
              kind="deals"
              label="Deal (optional)"
              value={deal}
              onChange={setDeal}
            />
          </div>
          <button
            className={buttonClass("primary")}
            disabled={!selected || !person}
            onClick={async () => {
              try {
                await crmApi("fireflies", {
                  id: selected,
                  person_ids: [person],
                  ...(deal ? { deal_id: deal } : {}),
                });
                crm.invalidate();
                crm.notify("Fireflies note saved to the record.");
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Attach meeting notes
          </button>
        </>
      )}
      <ResourceError message={error || resource.error} />
    </section>
  );
}
