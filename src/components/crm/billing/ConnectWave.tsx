"use client";
import { useEffect, useState } from "react";
import type { DealInvoice, Page, WaveLink } from "@/lib/crm/types";
import type { WaveCustomer } from "@/lib/wave/client";
import { crmApi } from "../api";
import { ResourceError } from "../CrmProvider";
import type { UiRecord } from "../types";
import { buttonClass } from "../ui/Field";
import { CancelButton, Modal, useUnsaved } from "../ui/Overlay";
import type { Act } from "./DealBilling";

type Row = {
  id: string;
  name: string;
  email: string | null;
  hint: string | null;
};
const HINTS = ["Same email as someone on this deal", "Same name as the company"];
type Customer = { id: string; name: string };
const and = (items: string[]) =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : items[0];

/**
 * The customers the deal has invoices from but isn't connected to, A to Z:
 * Delete lets a deal's customers go, and Undo brings it back with their
 * invoices. Saved unticked, their invoices leave the deal.
 */
function keptCustomers(invoices: DealInvoice[], links: WaveLink[]): Customer[] {
  const linked = new Set(links.map((l) => l.customer_id));
  return [
    ...new Map(
      invoices
        .filter((i) => !linked.has(i.wave_customer_id))
        .map((i) => [i.wave_customer_id, i.customer_name] as const),
    ),
  ]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
}

/** Words only, so "MEDstudy, Inc." and "medstudy inc" read the same. */
const words = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** One name inside the other, as whole words: "MEDstudy" is in "Crestmoor MEDstudy Program". */
function sameName(a: string, b: string) {
  const [x, y] = [words(a), words(b)];
  return (
    x.length >= 3 &&
    y.length >= 3 &&
    (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `))
  );
}

/**
 * The customers in the order they are likeliest: those whose email is one of
 * the people on the deal, then those named like the deal's company, then the
 * rest, each group A to Z. A connected customer Wave no longer lists comes
 * first, so it can be seen and unticked, then any the deal still has invoices
 * from, listed or not, so keeping those takes one tick.
 */
function rank(
  customers: WaveCustomer[],
  links: WaveLink[],
  kept: Customer[],
  people: UiRecord[],
  company: string | null | undefined,
): Row[] {
  const emails = new Set(
    people.flatMap((p) =>
      (p.identities ?? [])
        .filter((i) => i.kind === "email")
        .map((i) => i.value.trim().toLowerCase()),
    ),
  );
  const group = (c: WaveCustomer) =>
    c.email && emails.has(c.email.toLowerCase())
      ? 0
      : company && sameName(c.name, company)
        ? 1
        : 2;
  const listed = new Set(customers.map((c) => c.id));
  const gone = links
    .filter((l) => !listed.has(l.customer_id))
    .map((l) => ({
      id: l.customer_id,
      name: l.customer_name,
      email: null,
      hint: "No longer in Wave",
    }));
  const held = kept.map(({ id, name }) => {
    const c = customers.find((c) => c.id === id);
    return {
      id,
      name: c?.name ?? name,
      email: c?.email ?? null,
      hint: "Has invoices on this deal",
    };
  });
  const found = customers
    .filter((c) => !kept.some((k) => k.id === c.id))
    .map((c) => ({ c, group: group(c) }))
    .sort(
      (a, b) =>
        a.group - b.group ||
        a.c.name.localeCompare(b.c.name, undefined, { sensitivity: "base" }),
    )
    .map(({ c, group }) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      hint: HINTS[group] ?? null,
    }));
  return [...gone, ...held, ...found];
}

export function ConnectWave({
  dealId,
  links,
  invoices,
  companyName,
  act,
  busy,
  onClose,
  onSaved,
}: {
  dealId: string;
  links: WaveLink[];
  /** The deal's invoices, for the customers it has them from. */
  invoices: DealInvoice[];
  companyName?: string | null;
  act: Act;
  busy: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  // What the deal has when the list opens. A reload of the page behind it
  // doesn't ask Wave again or move the customers about.
  const [opened] = useState(() => ({
    links,
    kept: keptCustomers(invoices, links),
    companyName,
  }));
  const [rows, setRows] = useState<Row[] | null>(null),
    [loadError, setLoadError] = useState(""),
    [ticked, setTicked] = useState(
      () => new Set(opened.links.map((l) => l.customer_id)),
    ),
    [error, setError] = useState("");
  const unsaved = useUnsaved([...ticked].sort());
  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      crmApi<WaveCustomer[]>(
        "wave/customers",
        undefined,
        undefined,
        abort.signal,
      ),
      // Only for the order. Without the people it just has fewer matches.
      crmApi<Page<UiRecord>>(
        `records/people?dealId=${dealId}`,
        undefined,
        undefined,
        abort.signal,
      ).catch(() => null),
    ])
      .then(([customers, people]) => {
        if (abort.signal.aborted) return;
        setRows(
          rank(
            customers,
            opened.links,
            opened.kept,
            people?.items ?? [],
            opened.companyName,
          ),
        );
      })
      .catch((e) => {
        if (!abort.signal.aborted) setLoadError((e as Error).message);
      });
    return () => abort.abort();
  }, [dealId, opened]);
  // Customers that are unticked take their invoices with them, and so do
  // those the deal still has invoices from while they aren't ticked.
  const dropping = opened.links.some((l) => !ticked.has(l.customer_id));
  const leaving = (rows ?? [])
    .filter((r) => opened.kept.some((k) => k.id === r.id) && !ticked.has(r.id))
    .map((r) => r.name);
  async function save() {
    const customers = (rows ?? [])
      .filter((r) => ticked.has(r.id))
      .map(({ id, name }) => ({ id, name }));
    const message = await act(() =>
      crmApi(`deals/${dealId}/wave-customers`, { customers }),
    );
    if (message === null) onSaved();
    else setError(message);
  }
  return (
    <Modal
      title="Connect Wave customers"
      onClose={onClose}
      unsaved={unsaved}
      footer={
        <>
          <CancelButton disabled={busy} />
          <button
            type="button"
            className={buttonClass("primary")}
            disabled={busy || rows === null}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <p className="crm-muted">
        Tick the Wave customers whose invoices belong to this deal.
      </p>
      {rows === null && !loadError && (
        <p className="crm-muted">Loading Wave customers…</p>
      )}
      <ResourceError message={loadError} />
      {rows?.length === 0 && (
        <p className="crm-muted">Wave has no customers yet.</p>
      )}
      {rows && rows.length > 0 && (
        <div className="crm-billing-picks">
          {rows.map((row) => (
            <label key={row.id} className="crm-check crm-billing-pick">
              <input
                type="checkbox"
                checked={ticked.has(row.id)}
                onChange={() =>
                  setTicked((all) => {
                    const next = new Set(all);
                    if (!next.delete(row.id)) next.add(row.id);
                    return next;
                  })
                }
              />
              <span className="crm-billing-grow">
                <strong>{row.name}</strong>
                {row.email && <small>{row.email}</small>}
                {row.hint && <small>{row.hint}</small>}
              </span>
            </label>
          ))}
        </div>
      )}
      {dropping && (
        <p className="crm-billing-note">
          Invoices from customers you untick leave this deal, and any work
          matched to them goes back to To bill.
        </p>
      )}
      {leaving.length > 0 && (
        <p className="crm-billing-note">
          {`Tick ${and(leaving)} to keep ${leaving.length > 1 ? "their" : "its"} invoices on this deal. Otherwise they leave it, and any work matched to them goes back to To bill.`}
        </p>
      )}
      <ResourceError message={error} />
    </Modal>
  );
}
