"use client";
import { useState } from "react";
import { useCrm, useCrmResource, ResourceError } from "./CrmProvider";
import { crmApi } from "./api";
import { RecordPicker } from "./RecordPicker";
import { buttonClass, inputClass } from "./ui/Field";
interface Review {
  id: string;
  kind: string;
  payload: {
    reason?: string;
    name?: string;
    identities?: Array<{ kind: string; value: string }>;
    conversation_id?: string;
    candidate_ids?: string[];
  };
  /** Candidates that were deleted. */
  deleted_people?: Array<{ id: string; name: string }> | null;
}
export function ReviewList() {
  const [offset, setOffset] = useState(0),
    { data, error } = useCrmResource<{ items: Review[]; total: number }>(
      `reviews?offset=${offset}`,
    );
  return (
    <section className="crm-review-list">
      <div className="crm-section-heading">
        <h2>
          Needs a look <small>{data?.total ?? 0}</small>
        </h2>
      </div>
      <ResourceError message={error} />
      {data?.items.map((item) => (
        <ReviewItem key={item.id} item={item} />
      ))}
      {data?.total === 0 && (
        <p className="crm-muted">No uncertain matches or dates to review.</p>
      )}
      <div className="crm-pagination">
        {offset > 0 && (
          <button
            className="crm-ink-link"
            onClick={() => setOffset(Math.max(0, offset - 50))}
          >
            Previous
          </button>
        )}
        {data && offset + 50 < data.total && (
          <button
            className="crm-ink-link"
            onClick={() => setOffset(offset + 50)}
          >
            Next
          </button>
        )}
      </div>
    </section>
  );
}
function ReviewItem({ item }: { item: Review }) {
  const crm = useCrm(),
    [recordId, setRecordId] = useState(""),
    [name, setName] = useState(item.payload.name ?? ""),
    [date, setDate] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function resolve(action: string) {
    setBusy(true);
    try {
      await crmApi(`reviews/${item.id}`, {
        action,
        ...(action === "attach" ? { person_id: recordId } : {}),
        ...(action === "create" ? { name } : {}),
        ...(action === "link_deal" ? { deal_id: recordId } : {}),
        ...(action === "date" ? { date } : {}),
      });
      crm.invalidate();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** The address is on a deleted record: bring them back, and the address
   * stays theirs. */
  async function bringBack(personId: string) {
    setBusy(true);
    try {
      await crmApi("records/people/restore", { ids: [personId] });
      await crmApi(`reviews/${item.id}`, {
        action: "attach",
        person_id: personId,
      });
      crm.invalidate();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const identity = ["identity_match", "unknown_texter"].includes(item.kind),
    deleted = item.deleted_people ?? [],
    onlyDeleted =
      deleted.length > 0 &&
      deleted.length === (item.payload.candidate_ids?.length ?? 0);
  return (
    <article className="crm-review-item">
      <h3>
        {item.kind === "deal_choice"
          ? "Which deal is this about?"
          : item.kind === "date_choice"
            ? "Choose a follow-up date"
            : identity
              ? `Who is ${item.payload.name || "this contact"}?`
              : "Source needs attention"}
      </h3>
      <p className="crm-muted">{item.payload.reason?.replaceAll("_", " ")}</p>
      {item.payload.identities?.map((i) => (
        <p key={i.value}>
          {i.kind}: {i.value}
        </p>
      ))}
      {identity && onlyDeleted && (
        <>
          <p>{deleted[0].name} has this address and was deleted.</p>
          <button
            className={buttonClass()}
            disabled={busy}
            onClick={() => void bringBack(deleted[0].id)}
          >
            Bring back {deleted[0].name}
          </button>
        </>
      )}
      {identity && !onlyDeleted && (
        <>
          <RecordPicker
            kind="people"
            label="Existing person"
            value={recordId}
            onChange={setRecordId}
          />
          <button
            className={buttonClass()}
            disabled={!recordId || busy}
            onClick={() => void resolve("attach")}
          >
            Link to this person
          </button>
          <label>
            New person’s name
            <input
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button
            className={buttonClass()}
            disabled={!name.trim() || busy}
            onClick={() => void resolve("create")}
          >
            Create a different person
          </button>
        </>
      )}
      {item.kind === "deal_choice" && (
        <>
          <RecordPicker
            kind="deals"
            label="Deal"
            value={recordId}
            onChange={setRecordId}
          />
          <button
            className={buttonClass()}
            disabled={!recordId || busy}
            onClick={() => void resolve("link_deal")}
          >
            Link deal
          </button>
        </>
      )}
      {item.kind === "date_choice" && (
        <>
          <label>
            Agreed date
            <input
              type="date"
              className={inputClass}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <button
            className={buttonClass()}
            disabled={!date || busy}
            onClick={() => void resolve("date")}
          >
            Save date
          </button>
        </>
      )}
      {item.kind === "source_parse" && (
        <button
          className={buttonClass()}
          disabled={busy}
          onClick={() => void resolve("retry")}
        >
          Retry source
        </button>
      )}
      <button
        className="crm-ink-link"
        disabled={busy}
        onClick={() => void resolve("dismiss")}
      >
        Ignore
      </button>
      <ResourceError message={error} />
    </article>
  );
}
