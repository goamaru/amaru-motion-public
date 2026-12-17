"use client";
import { useRef, useState, type MouseEvent } from "react";
import type { BoardBilling, Stage, Deal } from "@/lib/crm/types";
import { crmApi } from "./api";
import {
  useCrm,
  useCrmResource,
  ResourceError,
  RecordLink,
  DealWith,
} from "./CrmProvider";
import { RecordForm } from "./RecordForm";
import { RecordsView } from "./RecordsView";
import { buttonClass, inputClass } from "./ui/Field";
import { money, moneyExact } from "./ui/Badges";
interface Board {
  stages: Stage[];
  totals: Array<{
    stage: string;
    currency: string;
    count: number;
    value_cents: string;
  }>;
  deals: Deal[];
  /** Ongoing deals in open or won stages, across the whole board. */
  ongoing?: number;
  /** The numbers for each ongoing deal on the page, by deal id. */
  billing?: Record<string, BoardBilling>;
}
/**
 * What an ongoing deal's card shows where a one-amount deal shows its value.
 * The figures read as on the deal page: cents kept, the average rounded.
 */
function OngoingLines({
  currency,
  billing,
}: {
  currency: string;
  billing?: BoardBilling;
}) {
  if (!billing) return <p>Ongoing</p>;
  const { summary, linked } = billing;
  const average = summary.averageMonthlyCents;
  const parts: string[] = [];
  if (summary.stillOwedCents > 0)
    parts.push(`${moneyExact(summary.stillOwedCents, currency)} still owed`);
  if (summary.notBilledCents > 0)
    parts.push(
      `${moneyExact(summary.notBilledCents, currency)} not billed yet`,
    );
  // Said only before anything exists. A deal that has billed and is paid up
  // says nothing here, nor does one whose invoices are all in another currency.
  if (
    parts.length === 0 &&
    summary.billedSoFarCents === 0 &&
    summary.otherCurrencyIds.length === 0
  )
    parts.push(linked ? "Nothing billed yet" : "Connect Wave");
  return (
    <>
      <p>
        {average === null
          ? "Ongoing"
          : `Ongoing · avg ${money(average, currency)} / mo`}
      </p>
      {parts.length > 0 && <small>{parts.join(" · ")}</small>}
    </>
  );
}
/** A card's controls, which keep their own action. */
const CONTROLS = "a, button, input, label, select, textarea, [role=button]";
/**
 * Whether a click on a deal's board card opens the deal: anywhere but on its
 * controls, unless the press selected text in the card. `before` is the text
 * selected when the press began: a draggable card keeps a selection through
 * clicks on it, and one left from before doesn't stop them.
 */
function opensDeal(event: MouseEvent<HTMLElement>, before: string) {
  const card = event.currentTarget;
  if (card.contains((event.target as Element).closest(CONTROLS))) return false;
  const selection = window.getSelection(),
    text = selection?.toString() ?? "";
  const selecting =
    !!selection &&
    text !== "" &&
    text !== before &&
    (card.contains(selection.anchorNode) || card.contains(selection.focusNode));
  return !selecting;
}
export function DealsView() {
  const crm = useCrm(),
    { data, error } = useCrmResource<Board>("board"),
    [list, setList] = useState(false),
    [stage, setStage] = useState(""),
    [adding, setAdding] = useState(false),
    [moving, setMoving] = useState<string | null>(null);
  // The text selected when the last press on a card began (see opensDeal).
  const selectedAtPress = useRef("");
  async function move(id: string, to: string) {
    const deal = data?.deals.find((d) => d.id === id);
    if (!deal) return;
    setMoving(id);
    try {
      await crmApi(`deals/${id}/stage`, { stage: to, revision: deal.revision });
      crm.invalidate();
    } catch (e) {
      crm.notify((e as Error).message);
    } finally {
      setMoving(null);
    }
  }
  // An older board has neither of these.
  const ongoing = data?.ongoing ?? 0,
    billing = data?.billing ?? {};
  const totals: Record<string, number> = {};
  for (const total of data?.totals ?? [])
    if (data?.stages.some((s) => s.key === total.stage && s.kind === "open"))
      totals[total.currency] =
        (totals[total.currency] ?? 0) + Number(total.value_cents);
  return (
    <div className="crm-view">
      <div className="crm-page-heading">
        <div>
          <h1>Pipeline</h1>
          <p>
            {Object.entries(totals)
              .map(([c, v]) => money(v, c))
              .join(" · ") || "No open value yet"}{" "}
            · Open opportunities
            {ongoing > 0 && ` · ${ongoing} ongoing`}
          </p>
        </div>
        <div className="crm-toolbar">
          <button
            className={buttonClass()}
            onClick={() => {
              setList(!list);
              setStage("");
            }}
          >
            {list ? "Board view" : "List view"}
          </button>
          <button
            className={buttonClass("primary")}
            onClick={() => setAdding(true)}
          >
            Add deal
          </button>
        </div>
      </div>
      <ResourceError message={error} />
      {list ? (
        <RecordsView key={stage} kind="deals" initialStage={stage} />
      ) : (
        <>
          <div className="crm-board">
            {data?.stages
              .filter((s) => s.kind !== "parked" && s.kind !== "lost")
              .map((s) => {
                const deals = data.deals.filter((d) => d.stage === s.key),
                  totals = data.totals.filter((t) => t.stage === s.key),
                  count = totals.reduce((n, t) => n + t.count, 0);
                return (
                  <section
                    key={s.key}
                    className={`crm-board-column crm-board-${s.kind}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = e.dataTransfer.getData("text/plain");
                      void move(id, s.key);
                    }}
                  >
                    <header>
                      <h2>
                        {s.label}
                        <span>{count}</span>
                      </h2>
                      <p>
                        {totals
                          .map((t) => money(t.value_cents, t.currency))
                          .join(" · ") || "—"}
                      </p>
                    </header>
                    {deals.map((d) => (
                      <article
                        key={d.id}
                        draggable={moving !== d.id}
                        onDragStart={(e) =>
                          e.dataTransfer.setData("text/plain", d.id)
                        }
                        onPointerDown={() => {
                          selectedAtPress.current =
                            window.getSelection()?.toString() ?? "";
                        }}
                        onClick={(e) => {
                          if (opensDeal(e, selectedAtPress.current))
                            crm.open({ kind: "deals", id: d.id });
                        }}
                        className="crm-deal-card"
                      >
                        <RecordLink kind="deals" id={d.id}>
                          {d.name}
                        </RecordLink>
                        {/* Who the deal is for: its company, or with no
                            company, the people on it. */}
                        <span className="crm-deal-who">
                          {d.company_id ? (
                            <RecordLink kind="companies" id={d.company_id}>
                              {d.company_name ?? "View company"}
                            </RecordLink>
                          ) : d.people?.length ? (
                            <DealWith people={d.people} />
                          ) : null}
                        </span>
                        {d.pricing === "ongoing" ? (
                          <OngoingLines
                            currency={d.currency}
                            billing={billing[d.id]}
                          />
                        ) : (
                          <p>{money(d.value_cents, d.currency)}</p>
                        )}
                        {/* Worded as on the deal's page. */}
                        <small>{d.next_step || "No next step yet"}</small>
                        <select
                          className={inputClass}
                          aria-label={`Stage for ${d.name}`}
                          disabled={moving === d.id}
                          value={d.stage}
                          onChange={(e) => void move(d.id, e.target.value)}
                        >
                          {data.stages.map((st) => (
                            <option key={st.key} value={st.key}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                      </article>
                    ))}
                    {count > deals.length && (
                      <button
                        className={buttonClass("link")}
                        onClick={() => {
                          setStage(s.key);
                          setList(true);
                        }}
                      >
                        View all {count} deals
                      </button>
                    )}
                  </section>
                );
              })}
          </div>
          <div className="crm-toolbar" style={{ marginTop: 16 }}>
            {data?.stages
              .filter((s) => s.kind === "parked" || s.kind === "lost")
              .map((s) => (
                <button
                  key={s.key}
                  className={buttonClass()}
                  onClick={() => {
                    setStage(s.key);
                    setList(true);
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void move(e.dataTransfer.getData("text/plain"), s.key);
                  }}
                >
                  {s.label} ·{" "}
                  {data.totals
                    .filter((t) => t.stage === s.key)
                    .reduce((n, t) => n + t.count, 0)}
                </button>
              ))}
          </div>
        </>
      )}
      {adding && (
        <RecordForm
          kind="deals"
          onClose={() => setAdding(false)}
          onSaved={(r) => crm.open({ kind: "deals", id: r.id })}
        />
      )}
    </div>
  );
}
