"use client";
import { useEffect, useId, useState } from "react";
import type { BillingSummary, DealBilling, DealInvoice } from "@/lib/crm/types";
import { waveErrorMessage, waveLinkMessage } from "@/lib/crm/billing/wave-copy";
import { dayInNewYork } from "@/lib/crm/dates";
import { crmApi } from "../api";
import { ResourceError } from "../CrmProvider";
import { money, moneyExact } from "../ui/Badges";
import { buttonClass } from "../ui/Field";
import type { Act } from "./DealBilling";
import { ConnectWave } from "./ConnectWave";
import { InvoiceRow } from "./InvoiceRow";
import { MatchWork } from "./MatchWork";

// Months are named from the date's own text, so no Date or time zone is involved.
const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );

/** The time now, kept fresh so "8 min ago" doesn't stand still on an open page. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
function ago(then: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** Years, then months, newest first, read from the invoice date's text and never a Date. */
function groupByDate(list: DealInvoice[]) {
  const years: Array<{
    year: string;
    months: Array<{ month: string; items: DealInvoice[] }>;
  }> = [];
  for (const i of [...list].sort((a, b) =>
    a.invoice_date < b.invoice_date ? 1 : a.invoice_date > b.invoice_date ? -1 : 0,
  )) {
    const month = i.invoice_date.slice(0, 7),
      year = month.slice(0, 4);
    let y = years.at(-1);
    if (y?.year !== year) years.push((y = { year, months: [] }));
    let m = y.months.at(-1);
    if (m?.month !== month) y.months.push((m = { month, items: [] }));
    m.items.push(i);
  }
  return years;
}

/** One line for each way a connected customer failed, however many failed that way. */
function problems(links: DealBilling["links"]): string[] {
  const latest = (times: Array<string | null>) =>
    Math.max(...times.map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite));
  return (["rejected", "unavailable", "not_found"] as const).flatMap((kind) => {
    const failing = links.filter((l) => l.last_error === kind);
    if (failing.length === 0) return [];
    const failedAt = latest(failing.map((l) => l.last_error_at));
    // The list is as old as its oldest customer. One never read leaves no "as of".
    const reads = failing.map((l) => l.last_good_at);
    const readAt = reads.every((t) => t !== null)
      ? Math.min(...reads.map((t) => Date.parse(t!)))
      : null;
    return [
      waveLinkMessage(
        kind,
        Number.isFinite(failedAt) ? new Date(failedAt) : null,
        readAt === null ? null : new Date(readAt),
      ),
    ];
  });
}

function averageLine(s: BillingSummary, currency: string, thisYear: string) {
  if (s.averageMonthlyCents !== null && s.averageSince) {
    const [year, month] = s.averageSince.split("-");
    // The bare month is ambiguous once the first invoice is over a year old.
    return `Averaging ${money(s.averageMonthlyCents, currency)} a month since ${MONTHS[Number(month) - 1]}${year === thisYear ? "" : ` ${year}`}`;
  }
  return s.billedSoFarCents > 0
    ? `${moneyExact(s.billedSoFarCents, currency)} billed so far`
    : null;
}

export function Invoices({
  dealId,
  billing,
  currency,
  companyName,
  noToken,
  act,
  busy,
  refreshAct,
  refreshing,
  onWaveChanged,
}: {
  dealId: string;
  billing: DealBilling;
  currency: string;
  companyName?: string | null;
  /** Wave says no key is saved. */
  noToken: boolean;
  act: Act;
  /** A change is being saved. */
  busy: boolean;
  /** Runs a Refresh, which has its own flag so it holds only the invoice actions. */
  refreshAct: Act;
  refreshing: boolean;
  onWaveChanged: () => void;
}) {
  const uid = useId(),
    now = useNow();
  const [matchingId, setMatchingId] = useState<string | null>(null),
    [connecting, setConnecting] = useState(false),
    [error, setError] = useState("");
  const { links, invoices, summary } = billing;
  const mine = invoices.filter((i) => i.currency === currency),
    others = invoices.filter((i) => i.currency !== currency),
    matching = invoices.find((i) => i.id === matchingId);
  const read = links
    .map((l) => (l.last_good_at ? Date.parse(l.last_good_at) : NaN))
    .filter(Number.isFinite);
  const average = averageLine(
    summary,
    currency,
    dayInNewYork(new Date(now)).slice(0, 4),
  );
  async function refresh() {
    setError("");
    const message = await refreshAct(() =>
      crmApi(`deals/${dealId}/wave-refresh`, {}),
    );
    // It couldn't start, or it did and brought the list up to date. Either way the
    // list on screen stays: a failed one is only ever said, never blanked.
    if (message === null) onWaveChanged();
    else setError(message);
  }
  async function toggle(i: DealInvoice) {
    setError(
      (await act(() =>
        crmApi(`invoices/${i.id}/left-out`, { left_out: !i.left_out }),
      )) ?? "",
    );
  }
  // Nothing connected and nothing stored: the section starts with this one step.
  const fresh = links.length === 0 && invoices.length === 0;
  // No key and nothing stored: the line stands in for the list. With invoices
  // stored it goes above them, and they stay.
  const bare = noToken && invoices.length === 0;
  // The invoice actions wait for a Refresh as well as for a change being saved.
  const held = busy || refreshing;
  const connect = (variant: "link" | "primary") => (
    <button
      type="button"
      className={buttonClass(variant)}
      disabled={held}
      onClick={() => setConnecting(true)}
    >
      Connect Wave customers
    </button>
  );
  const row = (i: DealInvoice) => (
    <InvoiceRow
      key={i.id}
      invoice={i}
      nameId={`${uid}-${i.id}`}
      busy={held}
      onMatch={
        i.status !== "DRAFT" && !i.left_out && i.currency === currency
          ? () => setMatchingId(i.id)
          : undefined
      }
      onToggle={() => void toggle(i)}
    />
  );
  return (
    <section className="crm-summary crm-billing">
      <div className="crm-section-heading">
        <h2>Invoices</h2>
        {!bare && !fresh && (
          <div className="crm-billing-actions">
            {connect("link")}
            {links.length > 0 && (
              <button
                type="button"
                className={buttonClass()}
                disabled={held}
                onClick={() => void refresh()}
              >
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            )}
          </div>
        )}
      </div>
      {bare ? (
        <p className="crm-billing-note">{waveErrorMessage("no_token")}</p>
      ) : (
        <>
          {noToken && (
            <p role="status" className="crm-error">
              {waveErrorMessage("no_token")}
            </p>
          )}
          {links.length > 0 && (
            <>
              <p className="crm-billing-note">
                {`From Wave · ${read.length ? `synced ${ago(Math.max(...read), now)}` : "not synced yet"}`}
              </p>
              <p className="crm-billing-note">
                {`Wave customers: ${links.map((l) => l.customer_name).join(", ")}`}
              </p>
            </>
          )}
          <ResourceError message={error} />
          {problems(links).map((message) => (
            <p key={message} role="status" className="crm-error">
              {message}
            </p>
          ))}
          {fresh && (
            <>
              <p className="crm-billing-note">
                No Wave customers are connected to this deal yet.
              </p>
              {connect("primary")}
            </>
          )}
          {!fresh && invoices.length === 0 && (
            <p className="crm-billing-note">
              No invoices yet. They arrive within the hour, or press Refresh.
            </p>
          )}
          {mine.length > 0 && (
            <>
              <p className="crm-billing-total">
                {`${moneyExact(summary.stillOwedCents, currency)} still owed${summary.overdueCount > 0 ? ` · ${summary.overdueCount} overdue` : ""}`}
              </p>
              {average && <p className="crm-billing-note">{average}</p>}
            </>
          )}
          {groupByDate(mine).map(({ year, months }) => {
            const totals = summary.years.find((y) => y.year === year);
            return (
              <div key={year} className="crm-billing-year">
                <h3>
                  {`${year} · ${moneyExact(totals?.billedCents ?? 0, currency)} billed · ${moneyExact(totals?.owedCents ?? 0, currency)} still owed`}
                </h3>
                {months.map(({ month, items }) => (
                  <div key={month}>
                    <h4>
                      {`${MONTHS[Number(month.slice(5)) - 1]} · ${moneyExact(totals?.months.find((m) => m.month === month)?.billedCents ?? 0, currency)}`}
                    </h4>
                    <ul className="crm-billing-list">{items.map(row)}</ul>
                  </div>
                ))}
              </div>
            );
          })}
          {others.length > 0 && (
            <div className="crm-billing-year">
              <h3>In other currencies</h3>
              <p className="crm-billing-note">
                These are listed on their own and are not added to the totals.
              </p>
              <ul className="crm-billing-list">{others.map(row)}</ul>
            </div>
          )}
        </>
      )}
      {connecting && (
        <ConnectWave
          dealId={dealId}
          links={links}
          invoices={invoices}
          companyName={companyName}
          act={act}
          busy={busy}
          onClose={() => setConnecting(false)}
          onSaved={() => {
            setConnecting(false);
            // Saved, so bring the customers' invoices in now, as Refresh does:
            // he shouldn't wait for the hourly check or have to know to press it.
            void refresh();
          }}
        />
      )}
      {matching && (
        <MatchWork
          invoice={matching}
          work={billing.work}
          act={act}
          busy={busy}
          onClose={() => setMatchingId(null)}
        />
      )}
    </section>
  );
}
