"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DealBilling as Billing } from "@/lib/crm/types";
import type { WaveStatus } from "@/lib/crm/billing/status";
import { crmApi } from "../api";
import { ResourceError, useCrm, useCrmResource } from "../CrmProvider";
import { Invoices } from "./Invoices";
import { Rates } from "./Rates";
import { ToBill } from "./ToBill";

/**
 * Runs a change to the deal's billing and reloads the CRM when it worked. When it
 * didn't, it answers with the server's own words (null means it worked), and
 * whatever was typed stays where it is.
 */
export type Act = (task: () => Promise<unknown>) => Promise<string | null>;

/** The deal's own currency: given, else read from what it already holds. */
function currencyOf(billing: Billing, given?: string): string {
  if (given) return given;
  // Years hold only invoices in the deal's currency, so the first one's is it.
  const first = billing.summary.years[0]?.months[0]?.invoiceIds[0];
  return (
    billing.invoices.find((i) => i.id === first)?.currency ??
    billing.work[0]?.currency ??
    billing.invoices[0]?.currency ??
    "USD"
  );
}

/**
 * What an ongoing deal's page shows below its facts: the rates, the work still
 * to bill, and the invoices Wave has for it.
 */
export function DealBilling({
  dealId,
  currency,
  companyName,
}: {
  dealId: string;
  currency?: string;
  /** The deal's company, to put customers named like it first. */
  companyName?: string | null;
}) {
  const { invalidate } = useCrm(),
    { data, error } = useCrmResource<Billing>(`deals/${dealId}/billing`);
  const [busy, setBusy] = useState(false),
    [refreshing, setRefreshing] = useState(false),
    [wave, setWave] = useState<WaveStatus | null>(null),
    [asked, setAsked] = useState(0);
  // Asked when the page opens and again after Refresh or Connect, not on every
  // reload of the CRM: each question reaches Wave, and all the page needs to
  // know is whether a key is saved. Anything else it learns from the invoices.
  useEffect(() => {
    const abort = new AbortController();
    crmApi<WaveStatus>("wave/status", undefined, undefined, abort.signal)
      .then((status) => {
        if (!abort.signal.aborted) setWave(status);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [asked]);
  // A change in progress is `busy` and holds every button. A Refresh can take up
  // a minute, so it has a flag of its own: it holds only the invoice actions, and
  // the rates and the work to bill (which need no Wave) stay usable meanwhile.
  const running = useCallback(
    (flag: (on: boolean) => void): Act =>
      async (task) => {
        flag(true);
        try {
          await task();
          invalidate();
          return null;
        } catch (e) {
          return (e as Error).message;
        } finally {
          flag(false);
        }
      },
    [invalidate],
  );
  const act = useMemo(() => running(setBusy), [running]),
    refreshAct = useMemo(() => running(setRefreshing), [running]);
  if (!data)
    return (
      <section className="crm-summary crm-billing">
        <ResourceError message={error} />
        {!error && <p className="crm-muted">Loading billing…</p>}
      </section>
    );
  const own = currencyOf(data, currency);
  return (
    <>
      <Rates
        dealId={dealId}
        rates={data.rates}
        currency={own}
        act={act}
        busy={busy}
      />
      <ToBill
        dealId={dealId}
        billing={data}
        currency={own}
        act={act}
        busy={busy}
      />
      <Invoices
        dealId={dealId}
        billing={data}
        currency={own}
        companyName={companyName}
        noToken={wave?.error === "no_token"}
        act={act}
        busy={busy}
        refreshAct={refreshAct}
        refreshing={refreshing}
        onWaveChanged={() => setAsked((n) => n + 1)}
      />
    </>
  );
}
