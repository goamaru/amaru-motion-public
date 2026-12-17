"use client";
// Career Hub RelationshipsView / CompaniesView at 1fdbc1b, adapted to server pages.
import { useState } from "react";
import { Plus, Search, Download } from "lucide-react";
import type { RecordKind } from "@/lib/crm/store/records";
import type { CrmSettings, Page } from "@/lib/crm/types";
import {
  PRIORITY_LABELS,
  RELATIONSHIP_LABELS,
  priorityLabel,
  relationshipLabel,
  stageLabel,
} from "@/lib/crm/fields";
import type { UiRecord } from "./types";
import {
  useCrmResource,
  useCrm,
  useDebounced,
  ResourceError,
  RecordLink,
  DealWith,
} from "./CrmProvider";
import { crmApi, downloadCsv } from "./api";
import { RecordForm } from "./RecordForm";
import { Confirm } from "./ui/Confirm";
import { buttonClass, inputClass, cardClass } from "./ui/Field";
import { dateLabel, domainsLabel, StatusBadge, money } from "./ui/Badges";
import {
  keptSentence,
  recordsLabel,
  useDeleteRecords,
} from "./useDeleteRecords";
export function RecordsView({
  kind,
  initialStage = "",
}: {
  kind: RecordKind;
  initialStage?: string;
}) {
  const crm = useCrm();
  const [q, setQ] = useState(""),
    [priority, setPriority] = useState(""),
    [relationship, setRelationship] = useState(""),
    [category, setCategory] = useState(""),
    [status, setStatus] = useState(""),
    [sort, setSort] = useState("name"),
    [cursor, setCursor] = useState<string | null>(null),
    [hidden, setHidden] = useState(false),
    [adding, setAdding] = useState(false),
    [exporting, setExporting] = useState(false),
    [moving, setMoving] = useState<string | null>(null),
    [ticked, setTicked] = useState<ReadonlySet<string>>(new Set()),
    [confirmDelete, setConfirmDelete] = useState(false),
    [deleting, setDeleting] = useState(false);
  const query = useDebounced(q),
    deleteRecords = useDeleteRecords();
  const filters = {
    q: query,
    priority,
    relationship,
    category,
    status,
    sort,
    ...(initialStage ? { stage: initialStage } : {}),
    hidden: String(hidden),
  };
  const params = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v),
  );
  if (cursor) params.set("cursor", cursor);
  const { data, error, loading } = useCrmResource<Page<UiRecord>>(
    `records/${kind}?${params}`,
  );
  // The board shows only open and won stages, so a parked or lost deal is
  // moved from here or from its record.
  const settings = useCrmResource<{ config: CrmSettings }>(
    kind === "deals" ? "settings" : null,
  );
  const stages = settings.data?.config.stages;
  // Ticks belong to the rows on screen: a new search, filter or page starts
  // with none, so Delete never reaches a row you can't see.
  const chosen = data?.items.filter((r) => ticked.has(r.id)) ?? [];
  function untick() {
    setTicked(new Set());
    setConfirmDelete(false);
  }
  function tick(id: string, on: boolean) {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setTicked(next);
    setConfirmDelete(false);
  }
  async function removeTicked() {
    setConfirmDelete(false);
    setDeleting(true);
    try {
      const { deleted, kept } = await deleteRecords(
        kind,
        chosen.map((r) => r.id),
      );
      if (!deleted.length && kept.length) crm.notify(keptSentence(kept));
      untick();
    } catch (e) {
      crm.notify((e as Error).message);
    } finally {
      setDeleting(false);
    }
  }
  async function move(r: UiRecord, to: string) {
    setMoving(r.id);
    try {
      await crmApi(`deals/${r.id}/stage`, { stage: to, revision: r.revision });
      crm.notify(
        `Moved ${r.name} to ${stages?.find((s) => s.key === to)?.label ?? to}.`,
      );
      crm.invalidate();
    } catch (e) {
      crm.notify((e as Error).message);
    } finally {
      setMoving(null);
    }
  }
  const update = (fn: (v: string) => void) => (value: string) => {
    fn(value);
    setCursor(null);
    untick();
  };
  async function exportAll() {
    setExporting(true);
    try {
      const all: Record<string, unknown>[] = [];
      let next: string | null = null;
      do {
        const p = new URLSearchParams(Object.entries(filters));
        if (next) p.set("cursor", next);
        const page = await crmApi<Page<UiRecord>>(`records/${kind}?${p}`);
        for (const row of page.items) {
          const {
            id,
            name,
            notes,
            company_name,
            title,
            priority,
            category,
            relationship,
            stage,
            stage_label,
            pricing,
            value_cents,
            currency,
            next_step,
            website,
            identities,
            last_contact_at,
          } = row;
          all.push({
            id,
            name,
            company: company_name,
            title,
            // In words, as the CRM shows them. An import takes "Top 10" as
            // top10.
            priority: priority && priorityLabel(priority),
            category,
            relationship: relationship && relationshipLabel(relationship),
            stage: stage && (stage_label ?? stageLabel(stages ?? [], stage)),
            // An ongoing deal has no value; the list reads "Ongoing" there.
            value:
              pricing === "ongoing"
                ? "Ongoing"
                : value_cents == null
                  ? null
                  : Number(value_cents) / 100,
            currency,
            next_step,
            website,
            identities,
            last_contact_at,
            notes,
          });
        }
        next = page.nextCursor;
      } while (next);
      downloadCsv(`Motion-${kind}.csv`, all);
    } catch (e) {
      crm.notify((e as Error).message);
    } finally {
      setExporting(false);
    }
  }
  return (
    <div className="crm-view">
      <header className="crm-page-heading">
        <div>
          <h1>
            {kind === "people"
              ? "People"
              : kind === "companies"
                ? "Companies"
                : "Deals"}
          </h1>
          <p>
            {kind === "people"
              ? "Your professional relationships, with the next move in view."
              : kind === "companies"
                ? "Every conversation across every person at an organization."
                : "Opportunities, next steps, and where each one stands."}
          </p>
        </div>
        <div className="crm-toolbar">
          <button
            className={buttonClass()}
            onClick={() => void exportAll()}
            disabled={exporting}
          >
            <Download size={16} />
            {exporting ? "Exporting…" : "Export spreadsheet"}
          </button>
          <button
            className={buttonClass("primary")}
            onClick={() => setAdding(true)}
          >
            <Plus size={16} />
            Add{" "}
            {kind === "people"
              ? "person"
              : kind === "companies"
                ? "company"
                : "deal"}
          </button>
        </div>
      </header>
      <section className={`${cardClass} overflow-hidden`}>
        <div className="crm-list-filters">
          <label className="crm-search">
            <Search size={16} />
            <input
              aria-label={`Search ${kind}`}
              type="search"
              value={q}
              onChange={(e) => update(setQ)(e.target.value)}
              placeholder={`Search ${kind}`}
              className={inputClass}
            />
          </label>
          {kind !== "deals" && (
            <>
              <select
                aria-label="Status"
                value={status}
                onChange={(e) => update(setStatus)(e.target.value)}
                className={inputClass}
              >
                <option value="">All statuses</option>
                {[
                  "your_move",
                  "follow_up",
                  "coming_up",
                  "needs_review",
                  "none",
                ].map((s) => (
                  <option key={s} value={s}>
                    {s.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
              <select
                aria-label="Priority"
                value={priority}
                onChange={(e) => update(setPriority)(e.target.value)}
                className={inputClass}
              >
                <option value="">All priorities</option>
                {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                aria-label="Category"
                placeholder="Category"
                value={category}
                onChange={(e) => update(setCategory)(e.target.value)}
                className={inputClass}
              />
            </>
          )}
          {kind === "people" && (
            <select
              aria-label="Relationship"
              className={inputClass}
              value={relationship}
              onChange={(e) => update(setRelationship)(e.target.value)}
            >
              <option value="">All relationships</option>
              {Object.entries(RELATIONSHIP_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
          {/* Deals sort by when they last changed, under Last contact's
              value. They have no next follow-up. */}
          <select
            aria-label="Sort records"
            value={sort}
            onChange={(e) => update(setSort)(e.target.value)}
            className={inputClass}
          >
            <option value="name">Name</option>
            <option value="last_contact">
              {kind === "deals" ? "Recently changed" : "Last contact"}
            </option>
            {kind !== "deals" && (
              <option value="next_followup">Next follow-up</option>
            )}
          </select>
          {kind === "people" && (
            <label className="crm-check">
              <input
                type="checkbox"
                checked={hidden}
                onChange={(e) => {
                  setHidden(e.target.checked);
                  setCursor(null);
                  untick();
                }}
              />
              Include hidden
            </label>
          )}
        </div>
        <ResourceError message={error} />
        {chosen.length > 0 && (
          <div
            className="crm-bulk-bar"
            role="region"
            aria-label="Ticked records"
          >
            <span>{chosen.length} selected</span>
            {confirmDelete ? (
              <Confirm
                message={`Delete ${recordsLabel(kind, chosen)}?`}
                confirmLabel="Delete"
                onConfirm={() => void removeTicked()}
                onCancel={() => setConfirmDelete(false)}
              />
            ) : (
              <button
                className={buttonClass("danger")}
                disabled={deleting}
                onClick={() => setConfirmDelete(true)}
              >
                Delete
              </button>
            )}
            <button className={buttonClass("link")} onClick={untick}>
              Clear
            </button>
          </div>
        )}
        {loading && !data && <div className="crm-empty">Loading {kind}…</div>}
        {data?.items.length === 0 && (
          <div className="crm-empty">
            <h2>No {kind} match yet.</h2>
            <p>
              {q || priority || category
                ? "Try a different search or filter."
                : "Add a record or import your existing relationships to get started."}
            </p>
          </div>
        )}
        {!!data?.items.length && (
          <>
            <div className="crm-table-scroll">
              <table className="crm-table">
                <thead>
                  <tr>
                    <th className="crm-tick">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={chosen.length === data.items.length}
                        ref={(box) => {
                          if (box)
                            box.indeterminate =
                              chosen.length > 0 &&
                              chosen.length < data.items.length;
                        }}
                        onChange={(e) => {
                          setTicked(
                            new Set(
                              e.target.checked
                                ? data.items.map((r) => r.id)
                                : [],
                            ),
                          );
                          setConfirmDelete(false);
                        }}
                      />
                    </th>
                    <th>Name</th>
                    <th>{kind === "companies" ? "People" : "Company"}</th>
                    <th>{kind === "deals" ? "Stage" : "Last contact"}</th>
                    <th>{kind === "deals" ? "Value" : "Status"}</th>
                    <th>
                      {kind === "deals" ? "Next step" : "Priority / category"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((r) => (
                    <tr key={r.id}>
                      <td className="crm-tick">
                        <input
                          type="checkbox"
                          aria-label={`Select ${r.name}`}
                          checked={ticked.has(r.id)}
                          onChange={(e) => tick(r.id, e.target.checked)}
                        />
                      </td>
                      <td>
                        <RecordLink kind={kind} id={r.id}>
                          {r.name}
                        </RecordLink>
                        {r.title && <small>{r.title}</small>}
                        {kind === "companies" && domainsLabel(r) && (
                          <small>{domainsLabel(r)}</small>
                        )}
                        {r.draft_ids?.length ? (
                          <span className="crm-badge crm-badge-blue">
                            Draft ready
                          </span>
                        ) : null}
                      </td>
                      <td>
                        {kind === "companies" ? (
                          (r.people_count ?? 0)
                        ) : r.company_id ? (
                          <RecordLink kind="companies" id={r.company_id}>
                            {r.company_name ?? "View company"}
                          </RecordLink>
                        ) : kind === "deals" && r.people?.length ? (
                          <DealWith people={r.people} />
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {kind === "deals" && stages ? (
                          <select
                            className={inputClass}
                            aria-label={`Stage for ${r.name}`}
                            value={r.stage}
                            disabled={moving === r.id}
                            onChange={(e) => void move(r, e.target.value)}
                          >
                            {stages.map((s) => (
                              <option key={s.key} value={s.key}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        ) : kind === "deals" ? (
                          // Until Settings load, the name the list came with.
                          (r.stage_label ?? r.stage)
                        ) : (
                          dateLabel(r.last_contact_at)
                        )}
                      </td>
                      <td>
                        {kind === "deals" ? (
                          r.pricing === "ongoing" ? (
                            "Ongoing"
                          ) : (
                            money(r.value_cents, r.currency)
                          )
                        ) : (
                          <StatusBadge status={r.followup_status ?? "none"} />
                        )}
                      </td>
                      <td>
                        {(kind === "deals"
                          ? [r.next_step]
                          : [
                              r.priority && priorityLabel(r.priority),
                              r.category,
                            ]
                        )
                          .filter(Boolean)
                          .join(" · ") || "—"}
                        {kind === "companies" &&
                          r.open_values &&
                          Object.entries(r.open_values).map(
                            ([currency, value]) => (
                              <small key={currency}>
                                {money(value, currency)} open
                              </small>
                            ),
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <footer className="crm-pagination">
              <span>
                {data.items.length} shown · {data.total} total matching records
              </span>
              {cursor && (
                <button
                  className={buttonClass()}
                  onClick={() => {
                    setCursor(null);
                    untick();
                  }}
                >
                  First page
                </button>
              )}
              {data.nextCursor && (
                <button
                  className={buttonClass()}
                  onClick={() => {
                    setCursor(data.nextCursor);
                    untick();
                  }}
                >
                  Next page
                </button>
              )}
            </footer>
          </>
        )}
      </section>
      {adding && (
        <RecordForm
          kind={kind}
          onClose={() => setAdding(false)}
          onSaved={(row) => crm.open({ kind, id: row.id })}
        />
      )}
    </div>
  );
}
