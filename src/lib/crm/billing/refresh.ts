import {
  WaveError,
  listInvoices,
  resolveBusinessId,
  type WaveErrorKind,
  type WaveInvoice,
} from "@/lib/wave/client";
import {
  applyWaveInvoices,
  dealBilling,
  dueWaveCustomers,
  recordWaveError,
} from "../store/billing";

/** What a refresh needs from Wave. Tests hand in a fake. */
export interface WaveApi {
  businessId(): Promise<string>;
  /** One customer's invoices: all of them, or only those changed since `since` (ISO 8601). */
  invoices(businessId: string, customerId: string, since: string | null): Promise<WaveInvoice[]>;
}

/** Wave itself, for one run. Every call it makes stops once `signal` aborts. */
export function liveWaveApi(signal?: AbortSignal): WaveApi {
  return {
    businessId: () => resolveBusinessId({ signal }),
    invoices: (businessId, customerId, since) =>
      listInvoices(businessId, customerId, since ? { modifiedAfter: since } : {}, { signal }),
  };
}

/** A run starts no new customer this close to its deadline, so the last one can finish. */
const START_MARGIN_MS = 15_000;

type Blocked = "no_token" | "choose_business";

/**
 * Whether an error is about the whole account rather than one customer. Settings already shows
 * both, so a run that meets one ends there and records nothing against any customer.
 */
const isBlocked = (kind: WaveErrorKind): kind is Blocked =>
  kind === "no_token" || kind === "choose_business";

/**
 * Brings the invoices of linked Wave customers up to date, and never changes anything in Wave.
 *
 * With `dealId` (the Refresh button) it reads the full list of every customer linked to that
 * deal, due or not. Without it (the hourly cron) it handles the customers `dueWaveCustomers`
 * names: the changes since their last poll, or the full list once a day.
 *
 * `checked` counts customers brought up to date, and `failed` those Wave could not be read for:
 * the error is recorded on each and its invoices stay as they were. A full list is applied only
 * after it was read to the end, since applying one removes every invoice missing from it. An
 * empty full list is one `listInvoices` has checked: it fails as not found for a customer Wave
 * doesn't have.
 *
 * A run starts no customer once `signal` aborts or the deadline (epoch ms) is within 15 s.
 */
export async function refreshWaveInvoices(o: {
  dealId?: string;
  deadline: number;
  signal?: AbortSignal;
  api?: WaveApi;
}): Promise<{ checked: number; failed: number; blocked: Blocked | null }> {
  const api = o.api ?? liveWaveApi(o.signal);
  const customers: Array<{ customer_id: string; full: boolean; since: string | null }> =
    o.dealId !== undefined
      ? (await dealBilling(o.dealId)).links.map((link) => ({
          customer_id: link.customer_id,
          full: true,
          since: null,
        }))
      : await dueWaveCustomers(new Date());
  const stopped = () => o.signal?.aborted === true || Date.now() >= o.deadline - START_MARGIN_MS;
  const result: { checked: number; failed: number; blocked: Blocked | null } = {
    checked: 0,
    failed: 0,
    blocked: null,
  };
  if (customers.length === 0 || stopped()) return result;

  let businessId: string;
  try {
    businessId = await api.businessId();
  } catch (error) {
    if (!(error instanceof WaveError)) throw error;
    if (isBlocked(error.kind)) return { ...result, blocked: error.kind };
    // We gave up on it ourselves. That is no news about Wave.
    if (o.signal?.aborted) return result;
    // Wave can't even say which business, so none of these could be read. Each one says so, or
    // its deal would go on showing old invoices with no word of why.
    for (const customer of customers) await recordWaveError(customer.customer_id, error.kind);
    return { ...result, failed: customers.length };
  }

  for (const customer of customers) {
    if (stopped()) break;
    let invoices: WaveInvoice[];
    try {
      invoices = await api.invoices(
        businessId,
        customer.customer_id,
        customer.full ? null : customer.since,
      );
    } catch (error) {
      if (!(error instanceof WaveError)) throw error;
      if (isBlocked(error.kind)) return { ...result, blocked: error.kind };
      if (o.signal?.aborted) break;
      await recordWaveError(customer.customer_id, error.kind);
      result.failed++;
      continue;
    }
    await applyWaveInvoices(customer.customer_id, invoices, customer.full ? "full" : "changes");
    result.checked++;
  }
  return result;
}
