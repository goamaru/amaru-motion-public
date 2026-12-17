"use client";
import Image from "next/image";
import { useEffect, useId, useState } from "react";
import { isAllowedSignInEmail } from "@/lib/auth-allowlist";
import { isPlaceholderName, isRealName } from "@/lib/crm/names";
import { priorityLabel, relationshipLabel, stageLabel } from "@/lib/crm/fields";
import type { CrmSettings, Namesake, Page } from "@/lib/crm/types";
import type { PersonResolution } from "@/lib/crm/store/people";
import type { RecordKind } from "@/lib/crm/store/records";
import type { UiRecord } from "./types";
import {
  useCrm,
  useCrmResource,
  ResourceError,
  RecordLink,
  DealWith,
  CrmScope,
  RefreshNotice,
} from "./CrmProvider";
import { crmApi, openCrmEmail } from "./api";
import { RecordPicker } from "./RecordPicker";
import { CancelButton, Modal } from "./ui/Overlay";
import { Confirm } from "./ui/Confirm";
import { buttonClass, inputClass } from "./ui/Field";
import { StatusBadge, dateLabel, domainsLabel, money } from "./ui/Badges";
import { RecordForm } from "./RecordForm";
import { SameNameQuestion } from "./SameNameQuestion";
import { dealField } from "./DealFields";
import { DealBilling } from "./billing/DealBilling";
import { ActivityList } from "./ActivityList";
import { keptSentence, useDeleteRecords } from "./useDeleteRecords";
import {
  EmailRecord,
  LogForm,
  AddIdentity,
  identityKinds,
} from "./RecordActions";
export function RecordBubble() {
  const crm = useCrm(),
    target = crm.history.at(-1)!;
  return (
    <div
      className={
        crm.expanded ? "crm-overlay-scope crm-expanded" : "crm-overlay-scope"
      }
    >
      <Modal
        wide
        full={crm.expanded}
        title={target.kind === "email" ? "Email contact" : "CRM record"}
        onClose={crm.close}
      >
        <CrmScope name="record">
          <div className="crm-record-nav">
            {crm.history.length > 1 && (
              <button className={buttonClass("link")} onClick={crm.back}>
                ← Back
              </button>
            )}
            {!crm.expanded && (
              <button className={buttonClass("link")} onClick={crm.expand}>
                Expand ↗
              </button>
            )}
            {crm.expanded && (
              <button className={buttonClass("link")} onClick={crm.close}>
                ← Back to workspace
              </button>
            )}
          </div>
          <RefreshNotice />
          {target.kind === "email" ? (
            <EmailLookup
              key={target.email}
              email={target.email}
              name={target.name}
            />
          ) : (
            <RecordDetail
              key={`${target.kind}:${target.id}`}
              kind={target.kind}
              id={target.id}
            />
          )}
        </CrmScope>
      </Modal>
    </div>
  );
}
/** What Add to CRM answers when it adds nobody: a question it asks in Needs
 * a look, or why Motion leaves the address out. */
type NotAdded = Extract<PersonResolution, { status: "review" | "excluded" }>;
/** Why Motion left an address out, in the words the email card uses, and
 * what to do about it. */
function whyNotAdded(
  answer: Extract<NotAdded, { status: "excluded" }>,
  email: string,
) {
  if (answer.reason === "internal")
    return `${email} is an Amaru address, and Motion keeps Amaru people out of the CRM.`;
  if (answer.reason === "never_track") {
    // The address, its domain, or for someone kept hidden as never tracked,
    // another address of theirs.
    const entry = answer.domain
      ? `${answer.domain} is`
      : answer.email
        ? "it's"
        : "another address of theirs, or its domain, is";
    return `Motion doesn't track ${email}: ${entry} on your Never track list in Settings. Remove it there, then add them again.`;
  }
  if (answer.reason === "dismissed")
    return `Motion asked who ${email} is in Today → Needs a look, and that was set to Ignore. Add them with People → Add person.`;
  return `Motion didn't add ${email}.`;
}
function EmailLookup({ email, name }: { email: string; name: string }) {
  const crm = useCrm(),
    { invalidate } = crm,
    { data, error } = useCrmResource<UiRecord | null>(
      `identity?email=${encodeURIComponent(email)}`,
    );
  const [busy, setBusy] = useState(false),
    [saveError, setSaveError] = useState(""),
    // Someone in Motion with this name, while the card asks if it's them.
    [namesake, setNamesake] = useState<Namesake | null>(null);
  // The team's own addresses, the ones that sign in to Motion: Motion keeps
  // them out of the CRM, as the email card does, so there's nothing to add.
  const amaru = isAllowedSignInEmail(email);
  // The email shows the sender's real name. A record that only has their
  // address (sync named it before seeing one) takes it; the server re-checks.
  const heal =
    !!data && isPlaceholderName(data.name, [email]) && isRealName(name, [email]);
  useEffect(() => {
    if (!heal) return;
    void crmApi<{ renamed: boolean }>("identity/name", { email, name })
      .then((result) => {
        if (result.renamed) invalidate();
      })
      .catch(() => {});
  }, [heal, email, name, invalidate]);
  /** Add to CRM. `sameName` answers the card's question about someone with
   *  the same name: "new", or the id of the person it is. */
  async function add(sameName = "ask") {
    setBusy(true);
    setSaveError("");
    try {
      const row = await crmApi<
        UiRecord | NotAdded | { status: "same_name"; person: Namesake }
      >("records/people", {
        name,
        identities: [{ kind: "email", value: email }],
        // Asked here, as Add person asks, while the card says itself why
        // nobody was added.
        same_name: sameName,
        says_why: true,
      });
      crm.invalidate();
      // Added, their record opens. Someone with the same name: the card
      // asks if it's them. Only a question Motion asks in Needs a look waits
      // there; otherwise the card says why nobody was added.
      if ("id" in row) crm.open({ kind: "people", id: row.id });
      else if (row.status === "same_name") setNamesake(row.person);
      else if (row.status === "review")
        crm.notify("Review the possible match in Today → Needs a look.");
      else setSaveError(whyNotAdded(row, email));
    } catch (e) {
      setNamesake(null);
      setSaveError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (data) return <RecordDetail kind="people" id={data.id} />;
  return (
    <div className="crm-empty">
      <h2>{name}</h2>
      <p>{email}</p>
      <ResourceError message={error || saveError} />
      {data === null && amaru && (
        <p>An Amaru address. Motion keeps Amaru people out of the CRM.</p>
      )}
      {data === null && !amaru && (
        <>
          <p>Not in your CRM yet</p>
          {namesake ? (
            <SameNameQuestion
              person={namesake}
              busy={busy}
              onAnswer={(answer) => void add(answer)}
              centered
            />
          ) : (
            <button
              className={buttonClass("primary")}
              disabled={busy}
              onClick={() => void add()}
            >
              Add to CRM
            </button>
          )}
        </>
      )}
    </div>
  );
}
export function RecordDetail({ kind, id }: { kind: RecordKind; id: string }) {
  const crm = useCrm(),
    { data: r, error } = useCrmResource<UiRecord>(`records/${kind}/${id}`),
    settings = useCrmResource<{ config: CrmSettings }>(
      kind === "deals" ? "settings" : null,
    );
  const [form, setForm] = useState<
      | "edit"
      | "deal"
      | "log"
      | "email"
      | "identity"
      | "person"
      | "link_person"
      | null
    >(null),
    [actionError, setActionError] = useState(""),
    [busy, setBusy] = useState(false),
    [until, setUntil] = useState(""),
    [confirmDelete, setConfirmDelete] = useState(false),
    // Someone on this deal, while Remove asks about their emails.
    [removing, setRemoving] = useState<UiRecord | null>(null);
  const uid = useId(),
    deleteRecords = useDeleteRecords(),
    stages = settings.data?.config.stages ?? [];
  async function act(path: string, body: unknown = {}, method?: string) {
    setBusy(true);
    setActionError("");
    try {
      const result = await crmApi<{ stale?: boolean }>(path, body, method);
      if (result?.stale)
        crm.notify("The source changed. Try again with the latest record.");
      crm.invalidate();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** Deleted, the record closes and the notice offers Undo. A company that
   * still has people or deals stays open and says so. */
  async function remove() {
    setConfirmDelete(false);
    setBusy(true);
    setActionError("");
    try {
      const { kept } = await deleteRecords(kind, [id]);
      if (kept.length) setActionError(keptSentence(kept));
      else if (crm.history.length > 1) crm.back();
      else crm.close();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!r)
    return (
      <>
        <ResourceError message={error} />
        {!error && <p>Loading record…</p>}
      </>
    );
  // Opened from an old link or an email address: nothing to do but bring it back.
  if (r.archived_at)
    return (
      <div className="crm-record">
        <div className="crm-record-deleted" role="status">
          <span>{r.name} was deleted.</span>
          <button
            className={buttonClass("primary")}
            disabled={busy}
            onClick={() => void act(`records/${kind}/restore`, { ids: [id] })}
          >
            Bring back
          </button>
        </div>
        <ResourceError message={actionError} />
      </div>
    );
  return (
    <div className="crm-record">
      <header className="crm-record-header">
        <div className="crm-avatar">
          {r.name
            .split(" ")
            .map((p) => p[0])
            .slice(0, 2)
            .join("")}
        </div>
        <div>
          <span className="crm-kicker">
            {kind === "people"
              ? "Person"
              : kind === "companies"
                ? "Company"
                : "Deal"}
          </span>
          <h1>{r.name}</h1>
          {kind === "companies" && domainsLabel(r) && (
            <p>
              <small>{domainsLabel(r)}</small>
            </p>
          )}
          <p>
            {r.title}
            {r.title && r.company_id ? " · " : ""}
            {r.company_id && (
              <RecordLink kind="companies" id={r.company_id}>
                {r.company_name ?? "View company"}
              </RecordLink>
            )}
            {kind === "deals" && !r.company_id && r.people?.length ? (
              <DealWith people={r.people} />
            ) : null}
            {kind === "companies" &&
              [
                r.category,
                r.priority && `Priority: ${priorityLabel(r.priority)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
          </p>
        </div>
      </header>
      {r.followUps?.[0] && (
        <div className="crm-record-status">
          <StatusBadge status={r.followUps[0].bucket ?? "none"} />
          <span>
            {r.followUps[0].reason} · {dateLabel(r.followUps[0].due_on)}
          </span>
        </div>
      )}
      <div className="crm-record-actions">
        <button
          className={buttonClass("primary")}
          onClick={() => setForm("email")}
        >
          Email
        </button>
        <button className={buttonClass()} onClick={() => setForm("log")}>
          Log activity
        </button>
        <button className={buttonClass()} onClick={() => setForm("edit")}>
          Edit
        </button>
        {kind !== "deals" && (
          <button className={buttonClass()} onClick={() => setForm("deal")}>
            Add deal
          </button>
        )}
        {kind === "companies" && (
          <button className={buttonClass()} onClick={() => setForm("person")}>
            Add person
          </button>
        )}
        {kind === "deals" && (
          <button
            className={buttonClass()}
            onClick={() => setForm("link_person")}
          >
            Link person
          </button>
        )}
        {kind === "people" && (
          <button
            className={buttonClass()}
            disabled={busy}
            onClick={async () => {
              try {
                await crmApi(
                  `records/people/${id}`,
                  { hidden: !r.hidden },
                  "PATCH",
                );
                crm.invalidate();
              } catch (e) {
                setActionError((e as Error).message);
              }
            }}
          >
            {r.hidden ? "Track again" : "Stop tracking"}
          </button>
        )}
        <label className="crm-snooze-label">
          Snooze until
          <input
            type="date"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
        </label>
        <button
          className={buttonClass()}
          disabled={!until || busy}
          onClick={() => void act(`records/${kind}/${id}/snooze`, { until })}
        >
          Snooze
        </button>
        {confirmDelete ? (
          <Confirm
            message={`Delete ${r.name}?`}
            confirmLabel="Delete"
            onConfirm={() => void remove()}
            onCancel={() => setConfirmDelete(false)}
          />
        ) : (
          <button
            className={buttonClass("danger")}
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
          >
            Delete
          </button>
        )}
      </div>
      <ResourceError message={actionError} />
      {kind === "deals" && (
        <section className="crm-record-facts">
          <label>
            {dealField("stage").label}
            <select
              className={inputClass}
              value={r.stage}
              disabled={busy}
              onChange={(e) =>
                void act(`deals/${id}/stage`, {
                  stage: e.target.value,
                  revision: r.revision,
                })
              }
            >
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <div>
            <small>{dealField("value_cents").label}</small>
            <strong>
              {r.pricing === "ongoing"
                ? "Ongoing"
                : money(r.value_cents, r.currency)}
            </strong>
          </div>
          <div>
            <small>{dealField("next_step").label}</small>
            <p>{r.next_step || "No next step yet"}</p>
          </div>
        </section>
      )}
      {kind === "deals" && r.pricing === "ongoing" && (
        <DealBilling
          dealId={id}
          currency={r.currency}
          companyName={r.company_name}
        />
      )}
      {kind !== "people" && (
        <section className="crm-summary">
          <div className="crm-section-heading">
            <h2>Where things stand</h2>
            <button
              className={buttonClass("link")}
              disabled={busy}
              onClick={() => void act(`summaries/${kind}/${id}`)}
            >
              Refresh summary
            </button>
          </div>
          <p>
            {r.ai_summary ||
              "A summary will appear after there is activity to summarize."}
          </p>
          {r.ai_summary_at && (
            <small>Updated {dateLabel(r.ai_summary_at)}</small>
          )}
        </section>
      )}
      {kind === "companies" && (
        <section className="crm-summary">
          <div className="crm-section-heading">
            <h2>What they do</h2>
            <button
              className={buttonClass("link")}
              disabled={!r.website || busy}
              onClick={() => void act(`companies/${id}/enrich`)}
            >
              Read public website
            </button>
          </div>
          {r.logo_url && r.logo_url.startsWith("https://") && (
            <Image
              src={r.logo_url}
              width={120}
              height={60}
              unoptimized
              alt=""
              className="crm-company-logo"
              referrerPolicy="no-referrer"
            />
          )}
          <p>
            {r.description ||
              "Add a website to bring in its public description and logo."}
          </p>
          {r.website && /^https?:\/\//.test(r.website) && (
            <a href={r.website} target="_blank" rel="noreferrer">
              {r.website}
            </a>
          )}
        </section>
      )}
      {kind === "people" && (
        <section className="crm-summary">
          <div className="crm-section-heading">
            <h2>Known as</h2>
            <button
              className={buttonClass("link")}
              onClick={() => setForm("identity")}
            >
              Add identity
            </button>
          </div>
          {r.identities?.map((i, n) => (
            <p key={`${i.kind}:${i.value}`}>
              <small>{identityKinds[i.kind]?.name ?? i.kind} · </small>
              <span id={`${uid}-identity-${n}`}>
                {i.kind === "linkedin" ? (
                  <a href={i.value} target="_blank" rel="noreferrer">
                    {i.value}
                  </a>
                ) : (
                  i.value
                )}
              </span>
              {/* Sync files mail by address, so an email stays. */}
              {i.kind !== "email" && (
                <>
                  {" "}
                  <button
                    type="button"
                    className={buttonClass("link")}
                    disabled={busy}
                    aria-describedby={`${uid}-identity-${n}`}
                    onClick={() =>
                      void act(
                        `identity/${id}`,
                        { kind: i.kind, from: i.value, to: null },
                        "PATCH",
                      )
                    }
                  >
                    Remove
                  </button>
                </>
              )}
            </p>
          ))}
          {!r.identities?.length && <p>No identities added.</p>}
          <p className="crm-muted">
            {[
              r.relationship && relationshipLabel(r.relationship),
              r.category,
              r.priority && `Priority: ${priorityLabel(r.priority)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {r.draft_ids?.length ? (
            <div>
              {r.draft_ids.map((draft, i) => (
                <button
                  key={draft}
                  className={buttonClass("link")}
                  onClick={() => {
                    crm.close();
                    openCrmEmail({ draftId: draft });
                  }}
                >
                  Open draft{r.draft_ids!.length > 1 ? ` ${i + 1}` : ""}
                </button>
              ))}
            </div>
          ) : null}
        </section>
      )}
      {r.notes && (
        <section className="crm-summary">
          <h2>Notes</h2>
          <p className="crm-source-text">{r.notes}</p>
        </section>
      )}
      {kind !== "people" && (
        <RelatedRecords
          kind="people"
          // Everyone on a deal, hidden or not: they're on it.
          filter={
            kind === "companies"
              ? `companyId=${id}`
              : `dealId=${id}&hidden=true`
          }
          onRemove={kind === "deals" ? setRemoving : undefined}
        />
      )}{" "}
      {kind === "companies" && (
        <RelatedRecords kind="deals" filter={`companyId=${id}`} />
      )}{" "}
      {kind === "people" && r.deals && r.deals.length > 0 && (
        <section className="crm-summary">
          <h2>Deals</h2>
          {r.deals.map((d) => (
            <p key={d.id}>
              <RecordLink kind="deals" id={d.id}>
                {d.name}
              </RecordLink>
            </p>
          ))}
        </section>
      )}
      {kind === "deals" && r.stageEvents && r.stageEvents.length > 0 && (
        <section className="crm-summary">
          <h2>Stage history</h2>
          {r.stageEvents.map((event) => (
            <p key={event.id}>
              {stageLabel(stages, event.from_stage)} →{" "}
              {stageLabel(stages, event.to_stage)} ·{" "}
              {event.changed_by === "ai" ? "Moved by AI" : "Moved by you"}
              {/* Hand moves saved before they went without a reason have
                  this one, which says it again. */}
              {event.reason && event.reason !== "Moved by you"
                ? `: ${event.reason}`
                : ""}{" "}
              {event.changed_by === "ai" && !event.undone_at && (
                <button
                  className={buttonClass("link")}
                  disabled={busy}
                  onClick={() => void act(`stage-events/${event.id}/undo`)}
                >
                  Undo
                </button>
              )}
              {event.undone_at && <small> · Undone</small>}
            </p>
          ))}
        </section>
      )}
      <ActivityList kind={kind} id={id} />
      {form === "edit" && (
        <RecordForm kind={kind} record={r} onClose={() => setForm(null)} />
      )}{" "}
      {form === "deal" && (
        <RecordForm
          kind="deals"
          companyId={kind === "companies" ? id : (r.company_id ?? undefined)}
          personId={kind === "people" ? id : undefined}
          onClose={() => setForm(null)}
          onSaved={(row) => crm.open({ kind: "deals", id: row.id })}
        />
      )}{" "}
      {form === "log" && (
        <LogForm kind={kind} record={r} onClose={() => setForm(null)} />
      )}{" "}
      {form === "email" && (
        <EmailRecord kind={kind} record={r} onClose={() => setForm(null)} />
      )}{" "}
      {form === "person" && (
        <RecordForm
          kind="people"
          companyId={id}
          onClose={() => setForm(null)}
          onSaved={(row) => crm.open({ kind: "people", id: row.id })}
        />
      )}
      {form === "link_person" && (
        <LinkDealPerson dealId={id} onClose={() => setForm(null)} />
      )}
      {removing && (
        <RemoveDealPerson
          deal={r}
          person={removing}
          onClose={() => setRemoving(null)}
        />
      )}
      {form === "identity" && (
        <AddIdentity id={id} onClose={() => setForm(null)} />
      )}
    </div>
  );
}
function RelatedRecords({
  kind,
  filter,
  onRemove,
}: {
  kind: "people" | "deals";
  filter: string;
  /** A deal's people each get Remove. */
  onRemove?: (record: UiRecord) => void;
}) {
  const [cursor, setCursor] = useState<string | null>(null),
    { data, error } = useCrmResource<Page<UiRecord>>(
      `records/${kind}?${filter}${cursor ? `&cursor=${cursor}` : ""}`,
    );
  return (
    <section className="crm-summary">
      <h2>
        {kind === "people" ? "People" : "Deals"}{" "}
        {data && <small>({data.total})</small>}
      </h2>
      <ResourceError message={error} />
      {data?.items.map((r) => (
        <div key={r.id} className="crm-related-row">
          <span>
            <RecordLink kind={kind} id={r.id}>
              {r.name}
            </RecordLink>
            {r.hidden && <small> · hidden</small>}
          </span>
          {r.followup_status && <StatusBadge status={r.followup_status} />}
          <span className="crm-related-end">
            {/* A person's title; a deal's stage, by its name. */}
            <small>
              {kind === "deals" ? (r.stage_label ?? r.stage) : r.title}
            </small>
            {onRemove && (
              <button
                className={buttonClass("link")}
                aria-label={`Remove ${r.name}`}
                onClick={() => onRemove(r)}
              >
                Remove
              </button>
            )}
          </span>
        </div>
      ))}
      {data?.items.length === 0 && <p>No {kind} linked yet.</p>}
      <div className="crm-pagination">
        {cursor && (
          <button
            className={buttonClass("link")}
            onClick={() => setCursor(null)}
          >
            First page
          </button>
        )}
        {data?.nextCursor && (
          <button
            className={buttonClass("link")}
            onClick={() => setCursor(data.nextCursor)}
          >
            Next page
          </button>
        )}
      </div>
    </section>
  );
}

/** What Link person says it did: how many of their earlier conversations
 * joined the deal, or that its stage takes no email on its own. An older
 * server says neither, and the box just closes. */
function linkedNotice({
  linked,
  collects,
}: {
  linked?: number;
  collects?: boolean;
}) {
  if (collects === false)
    return "Linked. This deal's stage doesn't take email on its own, so add their emails with Add to pipeline.";
  if (collects !== true || typeof linked !== "number") return null;
  if (!linked) return "Linked. No earlier conversations joined the deal.";
  return linked === 1
    ? "Linked. 1 earlier conversation joined the deal."
    : `Linked. ${linked} earlier conversations joined the deal.`;
}
function LinkDealPerson({
  dealId,
  onClose,
}: {
  dealId: string;
  onClose: () => void;
}) {
  const crm = useCrm(),
    [person, setPerson] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <Modal title="Link a person to this deal" onClose={onClose}>
      <RecordPicker
        kind="people"
        value={person}
        onChange={setPerson}
        label="Person"
        includeHidden
      />
      <button
        className={buttonClass("primary")}
        disabled={!person || busy}
        onClick={async () => {
          setBusy(true);
          try {
            const result = await crmApi<{
              linked?: number;
              collects?: boolean;
            }>(`deals/${dealId}/person`, { person_id: person });
            crm.invalidate();
            const said = linkedNotice(result);
            if (said) crm.notify(said);
            onClose();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Link person
      </button>
      <ResourceError message={error} />
    </Modal>
  );
}
/** Remove asks whether someone's emails on the deal stay on it. Either way
 * they come off it, and their new emails aren't added to it. */
function RemoveDealPerson({
  deal,
  person,
  onClose,
}: {
  deal: UiRecord;
  person: UiRecord;
  onClose: () => void;
}) {
  const crm = useCrm(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    first = person.name.split(/\s+/)[0] || person.name;
  async function remove(keepEmails: boolean) {
    setBusy(true);
    setError("");
    try {
      await crmApi(`deals/${deal.id}/person`, {
        person_id: person.id,
        remove: true,
        keep_emails: keepEmails,
      });
      crm.invalidate();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`Take ${person.name} off ${deal.name}`}
      onClose={onClose}
      footer={
        <>
          <CancelButton disabled={busy} />
          <button
            className={buttonClass()}
            disabled={busy}
            onClick={() => void remove(false)}
          >
            Take them off
          </button>
          <button
            className={buttonClass("primary")}
            disabled={busy}
            onClick={() => void remove(true)}
          >
            Keep them on {deal.name}
          </button>
        </>
      }
    >
      <p>{`${first}'s new emails won't be added.`}</p>
      <p>{`${first}'s emails already on ${deal.name}:`}</p>
      <p className="crm-muted">
        {`Take them off: they leave ${deal.name}, except ones someone still on it is on.`}
      </p>
      <ResourceError message={error} />
    </Modal>
  );
}
