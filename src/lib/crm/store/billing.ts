import type { PoolClient } from "pg";
import { z } from "zod";
import type { WaveInvoice } from "@/lib/wave/client";
import { withCrmRead, withCrmTransaction } from "./transaction";
import { summarizeBilling } from "../billing/summary";
import { dayInNewYork } from "../dates";
import {
  CrmError,
  type DealBilling,
  type DealInvoice,
  type DealRate,
  type DealWork,
  type WaveLink,
} from "../types";

/** The same ceiling as a deal's Value, so whole cents stay exact in a JS number. */
const MAX_CENTS = 1_000_000_000_000;
const cents = z.int().min(0).max(MAX_CENTS);

const rateInput = z.strictObject({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(80),
  amount_cents: cents,
  unit: z.enum(["hour", "session", "client", "flat"]),
});

// A quantity arrives as a number or as the text a work line carries it in
// ("1.50"). It is kept to the column's two decimals, never rounded.
const quantity = z
  .union([z.number(), z.string().trim().min(1)])
  .transform(Number)
  .pipe(z.number().min(0.01).max(99_999_999.99).multipleOf(0.01));

// The currency is not here: work is always in the deal's own.
const workFields = {
  worked_on: z.iso.date(),
  description: z.string().trim().min(1).max(500),
  amount_cents: cents,
  rate_name: z.string().trim().min(1).max(80).nullable().optional(),
  quantity: quantity.nullable().optional(),
};
const newWork = z.strictObject(workFields);
const workPatch = z.strictObject(workFields).partial();

// pg hands BIGINT back as text and timestamps as Dates. Totals add these up, and
// the types promise numbers and text, so rows are converted on the way out.
interface RateRow extends Omit<DealRate, "amount_cents"> {
  amount_cents: string;
}
export interface WorkRow extends Omit<DealWork, "amount_cents" | "copied_at"> {
  amount_cents: string;
  copied_at: Date | null;
}
const RATE_COLUMNS = "id,deal_id,name,amount_cents,unit";
export const WORK_COLUMNS =
  "id,deal_id,worked_on,description,amount_cents,currency,rate_name,quantity,invoice_id,copied_at";
const toRate = (row: RateRow): DealRate => ({
  ...row,
  amount_cents: Number(row.amount_cents),
});
export const toWork = (row: WorkRow): DealWork => ({
  ...row,
  amount_cents: Number(row.amount_cents),
  copied_at: row.copied_at ? new Date(row.copied_at).toISOString() : null,
});

export interface InvoiceRow
  extends Omit<
    DealInvoice,
    "total_cents" | "paid_cents" | "due_cents" | "removed_at"
  > {
  total_cents: string;
  paid_cents: string;
  due_cents: string;
  removed_at: Date | null;
}
interface LinkRow extends Omit<WaveLink, "last_good_at" | "last_error_at"> {
  last_good_at: Date | null;
  last_error_at: Date | null;
}
export const INVOICE_COLUMNS =
  "id,deal_id,wave_invoice_id,wave_customer_id,customer_name,invoice_number,invoice_date,due_date,status,currency,total_cents,paid_cents,due_cents,view_url,lines,left_out,removed_at";
const LINK_COLUMNS =
  "customer_id,customer_name,last_good_at,last_error,last_error_at";
const iso = (time: Date | null) => (time ? new Date(time).toISOString() : null);
export const toInvoice = (row: InvoiceRow): DealInvoice => ({
  ...row,
  total_cents: Number(row.total_cents),
  paid_cents: Number(row.paid_cents),
  due_cents: Number(row.due_cents),
  removed_at: iso(row.removed_at),
});
const toLink = (row: LinkRow): WaveLink => ({
  ...row,
  last_good_at: iso(row.last_good_at),
  last_error_at: iso(row.last_error_at),
});

function requireOngoing(pricing: string) {
  if (pricing !== "ongoing")
    throw new CrmError("Make this deal ongoing first.", 409);
}

const alreadyOnInvoice = (invoiceNumber: string | null) =>
  new CrmError(
    `This work is already on invoice #${invoiceNumber}. Untick it there first.`,
    409,
  );

/** The deal a rate or work line is being added to. Only ongoing deals have either. */
async function ongoingDeal(c: PoolClient, u: string, dealId: string) {
  const deal = (
    await c.query<{ pricing: string; currency: string }>(
      "SELECT pricing,currency FROM crm_deals WHERE user_id=$1 AND id=$2 AND archived_at IS NULL",
      [u, dealId],
    )
  ).rows[0];
  if (!deal) throw new CrmError("Deal not found.", 404);
  requireOngoing(deal.pricing);
  return deal;
}

/** Whether a deal has any rates, work or invoices. All of them are in its currency. */
export async function dealHasBilling(
  c: PoolClient,
  u: string,
  dealId: string,
): Promise<boolean> {
  return (
    await c.query<{ found: boolean }>(
      `SELECT (EXISTS(SELECT 1 FROM crm_deal_rates WHERE user_id=$1 AND deal_id=$2)
        OR EXISTS(SELECT 1 FROM crm_deal_work WHERE user_id=$1 AND deal_id=$2)
        OR EXISTS(SELECT 1 FROM crm_deal_invoices WHERE user_id=$1 AND deal_id=$2)) AS found`,
      [u, dealId],
    )
  ).rows[0].found;
}

/**
 * What billing a deal has, in the order its page clears it: Wave customers,
 * which take their invoices along when unticked; invoices, which a deal
 * deleted and brought back keeps without its customers; then work; then
 * rates. Together they cover what dealHasBilling counts.
 */
export async function dealBillingKinds(
  c: PoolClient,
  u: string,
  dealId: string,
): Promise<{
  customers: boolean;
  invoices: boolean;
  work: boolean;
  rates: boolean;
}> {
  return (
    await c.query(
      `SELECT EXISTS(SELECT 1 FROM crm_deal_wave_customers WHERE user_id=$1 AND deal_id=$2) AS customers,
        EXISTS(SELECT 1 FROM crm_deal_invoices WHERE user_id=$1 AND deal_id=$2) AS invoices,
        EXISTS(SELECT 1 FROM crm_deal_work WHERE user_id=$1 AND deal_id=$2) AS work,
        EXISTS(SELECT 1 FROM crm_deal_rates WHERE user_id=$1 AND deal_id=$2) AS rates`,
      [u, dealId],
    )
  ).rows[0];
}

/** Adds a rate inside the caller's transaction. The deal is the caller's to have checked. */
export async function insertRate(
  c: PoolClient,
  u: string,
  dealId: string,
  rate: { name: string; amount_cents: number; unit: DealRate["unit"] },
): Promise<DealRate> {
  return toRate(
    (
      await c.query<RateRow>(
        `INSERT INTO crm_deal_rates(user_id,deal_id,name,amount_cents,unit) VALUES($1,$2,$3,$4,$5) RETURNING ${RATE_COLUMNS}`,
        [u, dealId, rate.name, rate.amount_cents, rate.unit],
      )
    ).rows[0],
  );
}

/**
 * Adds a rate to an ongoing deal, or changes one when `id` is given. A change
 * applies to work added afterwards: lines already entered keep their amounts.
 */
export async function saveRate(
  dealId: string,
  input: unknown,
): Promise<DealRate> {
  z.uuid().parse(dealId);
  const { id, ...rate } = rateInput.parse(input);
  return withCrmTransaction(async (c, u) => {
    await ongoingDeal(c, u, dealId);
    if (!id) return insertRate(c, u, dealId, rate);
    const row = (
      await c.query<RateRow>(
        `UPDATE crm_deal_rates SET name=$4,amount_cents=$5,unit=$6,updated_at=now() WHERE user_id=$1 AND deal_id=$2 AND id=$3 RETURNING ${RATE_COLUMNS}`,
        [u, dealId, id, rate.name, rate.amount_cents, rate.unit],
      )
    ).rows[0];
    if (!row) throw new CrmError("Rate not found.", 404);
    return toRate(row);
  });
}

export async function removeRate(rateId: string): Promise<{ ok: true }> {
  z.uuid().parse(rateId);
  return withCrmTransaction(async (c, u) => {
    const rate = (
      await c.query<{ pricing: string }>(
        "SELECT d.pricing FROM crm_deal_rates r JOIN crm_deals d ON d.user_id=r.user_id AND d.id=r.deal_id WHERE r.user_id=$1 AND r.id=$2 AND d.archived_at IS NULL",
        [u, rateId],
      )
    ).rows[0];
    if (!rate) throw new CrmError("Rate not found.", 404);
    requireOngoing(rate.pricing);
    await c.query("DELETE FROM crm_deal_rates WHERE user_id=$1 AND id=$2", [
      u,
      rateId,
    ]);
    return { ok: true as const };
  });
}

/**
 * Adds a line to an ongoing deal's To bill list, in the deal's currency. The
 * rate name and quantity are only what the amount was filled from, for display:
 * the amount is the line's own.
 */
export async function addWork(
  dealId: string,
  input: unknown,
): Promise<DealWork> {
  z.uuid().parse(dealId);
  const work = newWork.parse(input);
  return withCrmTransaction(async (c, u) => {
    const deal = await ongoingDeal(c, u, dealId);
    return toWork(
      (
        await c.query<WorkRow>(
          `INSERT INTO crm_deal_work(user_id,deal_id,worked_on,description,amount_cents,currency,rate_name,quantity) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${WORK_COLUMNS}`,
          [
            u,
            dealId,
            work.worked_on,
            work.description,
            work.amount_cents,
            deal.currency,
            work.rate_name ?? null,
            work.quantity ?? null,
          ],
        )
      ).rows[0],
    );
  });
}

/** A line can be changed or removed only while no invoice covers it. */
async function requireOpenWork(c: PoolClient, u: string, workId: string) {
  const work = (
    await c.query<{
      pricing: string;
      invoice_id: string | null;
      invoice_number: string | null;
    }>(
      `SELECT d.pricing,w.invoice_id,i.invoice_number
       FROM crm_deal_work w
       JOIN crm_deals d ON d.user_id=w.user_id AND d.id=w.deal_id
       LEFT JOIN crm_deal_invoices i ON i.user_id=w.user_id AND i.id=w.invoice_id
       WHERE w.user_id=$1 AND w.id=$2 AND d.archived_at IS NULL`,
      [u, workId],
    )
  ).rows[0];
  if (!work) throw new CrmError("Work not found.", 404);
  requireOngoing(work.pricing);
  if (work.invoice_id !== null) throw alreadyOnInvoice(work.invoice_number);
}

export async function editWork(
  workId: string,
  input: unknown,
): Promise<DealWork> {
  z.uuid().parse(workId);
  const entries = Object.entries(workPatch.parse(input));
  if (!entries.length) throw new CrmError("Choose a field to change.");
  return withCrmTransaction(async (c, u) => {
    await requireOpenWork(c, u, workId);
    // The keys come from the strict schema above, so they are always column names.
    const args: unknown[] = [u, workId];
    const differs: string[] = [];
    const assign = entries.map(([key, value]) => {
      args.push(value);
      if (key === "amount_cents" || key === "description")
        differs.push(`${key} IS DISTINCT FROM $${args.length}`);
      return `${key}=$${args.length}`;
    });
    // What was copied for Wave no longer matches a line whose amount or wording
    // changes. The form sends every field back; the same values change nothing.
    if (differs.length)
      assign.push(
        `copied_at=CASE WHEN ${differs.join(" OR ")} THEN NULL ELSE copied_at END`,
      );
    return toWork(
      (
        await c.query<WorkRow>(
          `UPDATE crm_deal_work SET ${assign.join(",")},updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING ${WORK_COLUMNS}`,
          args,
        )
      ).rows[0],
    );
  });
}

export async function removeWork(workId: string): Promise<{ ok: true }> {
  z.uuid().parse(workId);
  return withCrmTransaction(async (c, u) => {
    await requireOpenWork(c, u, workId);
    await c.query("DELETE FROM crm_deal_work WHERE user_id=$1 AND id=$2", [
      u,
      workId,
    ]);
    return { ok: true as const };
  });
}

/**
 * Records which To bill lines were just copied for Wave: those get the time, and
 * the deal's other open lines lose any earlier one. Lines already on an invoice,
 * and ids that aren't the deal's, are left alone.
 */
export async function markCopied(
  dealId: string,
  workIds: string[],
): Promise<{ ok: true }> {
  z.uuid().parse(dealId);
  const ids = z.array(z.uuid()).max(500).parse(workIds);
  return withCrmTransaction(async (c, u) => {
    await ongoingDeal(c, u, dealId);
    await c.query(
      "UPDATE crm_deal_work SET copied_at=CASE WHEN id=ANY($3::uuid[]) THEN now() END WHERE user_id=$1 AND deal_id=$2 AND invoice_id IS NULL",
      [u, dealId, ids],
    );
    return { ok: true as const };
  });
}

/**
 * Everything the deal page shows. Invoices Wave no longer lists are left out;
 * the rest, left-out ones included, come with the summary for today.
 */
export async function dealBilling(dealId: string): Promise<DealBilling> {
  z.uuid().parse(dealId);
  return withCrmRead(async (c, u) => {
    const deal = await ongoingDeal(c, u, dealId);
    const rates = (
      await c.query<RateRow>(
        `SELECT ${RATE_COLUMNS} FROM crm_deal_rates WHERE user_id=$1 AND deal_id=$2 ORDER BY created_at,id`,
        [u, dealId],
      )
    ).rows.map(toRate);
    const work = (
      await c.query<WorkRow>(
        `SELECT ${WORK_COLUMNS} FROM crm_deal_work WHERE user_id=$1 AND deal_id=$2 ORDER BY worked_on,created_at,id`,
        [u, dealId],
      )
    ).rows.map(toWork);
    const invoices = (
      await c.query<InvoiceRow>(
        `SELECT ${INVOICE_COLUMNS} FROM crm_deal_invoices WHERE user_id=$1 AND deal_id=$2 AND removed_at IS NULL ORDER BY invoice_date DESC,invoice_number DESC,id`,
        [u, dealId],
      )
    ).rows.map(toInvoice);
    const links = (
      await c.query<LinkRow>(
        `SELECT ${LINK_COLUMNS} FROM crm_deal_wave_customers WHERE user_id=$1 AND deal_id=$2 ORDER BY customer_name,customer_id`,
        [u, dealId],
      )
    ).rows.map(toLink);
    return {
      rates,
      work,
      invoices,
      links,
      summary: summarizeBilling({
        currency: deal.currency,
        invoices,
        work,
        today: dayInNewYork(),
      }),
    };
  });
}

const waveCustomersInput = z.strictObject({
  customers: z
    .array(
      // The list a customer is ticked from shows its email too. Only the id and
      // name are kept.
      z.object({
        id: z.string().trim().min(1).max(200),
        name: z.string().trim().min(1).max(300),
      }),
    )
    .max(20),
});

/**
 * Makes these the Wave customers of an ongoing deal. A customer belongs to one
 * deal at most. One that is dropped takes its invoices off the deal, and work
 * matched to them goes back to To bill. So do the invoices of any customer the
 * deal no longer has, which a deal deleted and brought back keeps.
 */
export async function setWaveCustomers(
  dealId: string,
  input: unknown,
): Promise<{ ok: true }> {
  z.uuid().parse(dealId);
  // A customer ticked twice is one customer.
  const customers = [
    ...new Map(
      waveCustomersInput
        .parse(input)
        .customers.map((customer) => [customer.id, customer] as const),
    ).values(),
  ];
  const ids = customers.map((customer) => customer.id);
  return withCrmTransaction(async (c, u) => {
    await ongoingDeal(c, u, dealId);
    // A customer already on another deal is left as it is and not counted, so
    // fewer rows than asked for means a clash. The one statement settles it,
    // even if the other deal took the customer a moment ago.
    const linked = await c.query(
      `INSERT INTO crm_deal_wave_customers(user_id,deal_id,customer_id,customer_name)
       SELECT $1::uuid,$2::uuid,x.id,x.name FROM unnest($3::text[],$4::text[]) AS x(id,name)
       ON CONFLICT (user_id,customer_id) DO UPDATE SET customer_name=EXCLUDED.customer_name,updated_at=now()
       WHERE crm_deal_wave_customers.deal_id=EXCLUDED.deal_id`,
      [u, dealId, ids, customers.map((customer) => customer.name)],
    );
    if (linked.rowCount !== customers.length) {
      const holder = (
        await c.query<{ name: string }>(
          `SELECT d.name FROM crm_deal_wave_customers w
           JOIN crm_deals d ON d.user_id=w.user_id AND d.id=w.deal_id
           WHERE w.user_id=$1 AND w.deal_id<>$2 AND w.customer_id=ANY($3::text[])
           ORDER BY array_position($3::text[],w.customer_id) LIMIT 1`,
          [u, dealId, ids],
        )
      ).rows[0];
      throw new CrmError(
        `That Wave customer is already connected to ${holder?.name ?? "another deal"}.`,
        409,
      );
    }
    await c.query(
      "DELETE FROM crm_deal_wave_customers WHERE user_id=$1 AND deal_id=$2 AND customer_id<>ALL($3::text[])",
      [u, dealId, ids],
    );
    // A deal's invoices are those of the customers ticked now; another deal
    // with one of the rest brings its invoices in on its next refresh. The
    // database ties work to an invoice by owner only, so the deal is checked here.
    await c.query(
      `UPDATE crm_deal_work SET invoice_id=NULL,updated_at=now() WHERE user_id=$1 AND deal_id=$2 AND invoice_id IN
       (SELECT id FROM crm_deal_invoices WHERE user_id=$1 AND deal_id=$2 AND wave_customer_id<>ALL($3::text[]))`,
      [u, dealId, ids],
    );
    await c.query(
      "DELETE FROM crm_deal_invoices WHERE user_id=$1 AND deal_id=$2 AND wave_customer_id<>ALL($3::text[])",
      [u, dealId, ids],
    );
    return { ok: true as const };
  });
}

/**
 * Brings what Wave returned for one linked customer into the store. "changes"
 * lists only invoices modified lately; "full" lists them all, so an invoice
 * missing from it was deleted in Wave. Whether the user left an invoice out is
 * never touched. Work matched to an invoice that is now a draft, or in another
 * currency than the deal's, goes back to To bill. A customer unlinked while
 * Wave was being read gets nothing.
 */
export async function applyWaveInvoices(
  customerId: string,
  invoices: WaveInvoice[],
  mode: "changes" | "full",
): Promise<{ upserted: number; removed: number }> {
  return withCrmTransaction(async (c, u) => {
    const link = (
      await c.query<{ deal_id: string }>(
        "SELECT deal_id FROM crm_deal_wave_customers WHERE user_id=$1 AND customer_id=$2",
        [u, customerId],
      )
    ).rows[0];
    if (!link) return { upserted: 0, removed: 0 };
    // Each invoice once, the last copy winning.
    const listed = [
      ...new Map(invoices.map((i) => [i.id, i] as const)).values(),
    ];
    const waveIds = listed.map((i) => i.id);

    // An invoice stored under another deal has been moved to this customer in
    // Wave. It follows the customer, and the old deal's work on it goes back to
    // To bill. The database ties work to an invoice by owner only, so the deal
    // is checked here.
    await c.query(
      `UPDATE crm_deal_work w SET invoice_id=NULL,updated_at=now() FROM crm_deal_invoices i
       WHERE w.user_id=$1 AND i.user_id=w.user_id AND i.id=w.invoice_id AND w.deal_id=i.deal_id
         AND i.deal_id<>$2 AND i.wave_invoice_id=ANY($3::text[])`,
      [u, link.deal_id, waveIds],
    );
    for (const i of listed)
      await c.query(
        `INSERT INTO crm_deal_invoices(user_id,deal_id,wave_invoice_id,wave_customer_id,customer_name,invoice_number,invoice_date,due_date,status,currency,total_cents,paid_cents,due_cents,view_url,lines,wave_modified_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16)
         ON CONFLICT (user_id,wave_invoice_id) DO UPDATE SET
           deal_id=EXCLUDED.deal_id,wave_customer_id=EXCLUDED.wave_customer_id,customer_name=EXCLUDED.customer_name,
           invoice_number=EXCLUDED.invoice_number,invoice_date=EXCLUDED.invoice_date,due_date=EXCLUDED.due_date,
           status=EXCLUDED.status,currency=EXCLUDED.currency,total_cents=EXCLUDED.total_cents,
           paid_cents=EXCLUDED.paid_cents,due_cents=EXCLUDED.due_cents,view_url=EXCLUDED.view_url,
           lines=EXCLUDED.lines,wave_modified_at=EXCLUDED.wave_modified_at,
           synced_at=now(),removed_at=NULL,updated_at=now()`,
        [
          u,
          link.deal_id,
          i.id,
          customerId,
          i.customer.name,
          i.invoiceNumber,
          i.invoiceDate,
          i.dueDate,
          i.status,
          i.currency,
          i.totalCents,
          i.paidCents,
          i.dueCents,
          i.viewUrl,
          JSON.stringify(
            i.lines.map((line) => ({
              description: line.description,
              quantity: line.quantity,
              total_cents: line.totalCents,
            })),
          ),
          i.modifiedAt,
        ],
      );

    // An invoice that is a draft now, or in a currency other than the deal's,
    // counts nowhere, so work matched to it would be billed nowhere. It goes
    // back to To bill. The deal is checked here, since the database ties work
    // to an invoice by owner only.
    await c.query(
      `UPDATE crm_deal_work w SET invoice_id=NULL,updated_at=now()
       FROM crm_deal_invoices i JOIN crm_deals d ON d.user_id=i.user_id AND d.id=i.deal_id
       WHERE w.user_id=$1 AND i.user_id=w.user_id AND i.id=w.invoice_id AND w.deal_id=i.deal_id
         AND i.deal_id=$2 AND i.wave_customer_id=$3 AND (i.status='DRAFT' OR i.currency<>d.currency)`,
      [u, link.deal_id, customerId],
    );

    let removed = 0;
    if (mode === "full") {
      const gone = await c.query<{ id: string }>(
        `UPDATE crm_deal_invoices SET removed_at=now(),updated_at=now()
         WHERE user_id=$1 AND deal_id=$2 AND wave_customer_id=$3 AND removed_at IS NULL AND wave_invoice_id<>ALL($4::text[])
         RETURNING id`,
        [u, link.deal_id, customerId, waveIds],
      );
      removed = gone.rows.length;
      if (removed)
        await c.query(
          "UPDATE crm_deal_work SET invoice_id=NULL,updated_at=now() WHERE user_id=$1 AND deal_id=$2 AND invoice_id=ANY($3::uuid[])",
          [u, link.deal_id, gone.rows.map((row) => row.id)],
        );
    }
    await c.query(
      `UPDATE crm_deal_wave_customers SET last_poll_at=now(),last_full_at=CASE WHEN $3 THEN now() ELSE last_full_at END,
         last_good_at=now(),last_error=NULL,last_error_at=NULL,updated_at=now()
       WHERE user_id=$1 AND customer_id=$2`,
      [u, customerId, mode === "full"],
    );
    return { upserted: listed.length, removed };
  });
}

/**
 * Notes that Wave could not be read for this customer. The invoices, and the
 * times of the last poll and the last good one, stay as they were.
 */
export async function recordWaveError(
  customerId: string,
  kind: "rejected" | "unavailable" | "not_found",
): Promise<void> {
  await withCrmTransaction(async (c, u) => {
    await c.query(
      "UPDATE crm_deal_wave_customers SET last_error=$3,last_error_at=now() WHERE user_id=$1 AND customer_id=$2",
      [u, customerId, kind],
    );
  });
}

// The cron fires hourly at :17, and a poll records its time a few seconds after
// it started. Asking for a full hour would skip every other run, so a poll is
// due after 55 minutes, and a full refresh after a day less the same 5.
const POLL_DUE_MS = 55 * 60_000;
const FULL_DUE_MS = (24 * 60 - 5) * 60_000;
// A poll asks for changes from a little before the last one, so an invoice
// saved in Wave while that poll was running is not missed.
const POLL_OVERLAP_MS = 10 * 60_000;

/**
 * The linked customers to check now, longest unchecked first. `since` is the
 * ISO time to ask Wave for changes from, or null for a customer never polled.
 */
export async function dueWaveCustomers(now: Date): Promise<
  Array<{
    customer_id: string;
    deal_id: string;
    full: boolean;
    since: string | null;
  }>
> {
  const pollBefore = new Date(now.getTime() - POLL_DUE_MS);
  const fullBefore = new Date(now.getTime() - FULL_DUE_MS);
  return withCrmRead(async (c, u) =>
    (
      await c.query<{
        customer_id: string;
        deal_id: string;
        last_poll_at: Date | null;
        full: boolean;
      }>(
        `SELECT w.customer_id,w.deal_id,w.last_poll_at,(w.last_full_at IS NULL OR w.last_full_at<=$3) AS full
         FROM crm_deal_wave_customers w
         JOIN crm_deals d ON d.user_id=w.user_id AND d.id=w.deal_id
         WHERE w.user_id=$1 AND d.pricing='ongoing' AND d.archived_at IS NULL
           AND (w.last_poll_at IS NULL OR w.last_poll_at<=$2)
         ORDER BY w.last_poll_at NULLS FIRST,w.customer_id`,
        [u, pollBefore, fullBefore],
      )
    ).rows.map((row) => ({
      customer_id: row.customer_id,
      deal_id: row.deal_id,
      full: row.full,
      since: row.last_poll_at
        ? new Date(row.last_poll_at.getTime() - POLL_OVERLAP_MS).toISOString()
        : null,
    })),
  );
}

/**
 * An invoice the user can still act on: one of an ongoing deal that isn't
 * archived, and one Wave still lists.
 */
async function liveInvoice(c: PoolClient, u: string, invoiceId: string) {
  const invoice = (
    await c.query<{
      deal_id: string;
      left_out: boolean;
      status: string;
      currency: string;
      pricing: string;
      deal_currency: string;
    }>(
      `SELECT i.deal_id,i.left_out,i.status,i.currency,d.pricing,d.currency AS deal_currency
       FROM crm_deal_invoices i
       JOIN crm_deals d ON d.user_id=i.user_id AND d.id=i.deal_id
       WHERE i.user_id=$1 AND i.id=$2 AND i.removed_at IS NULL AND d.archived_at IS NULL`,
      [u, invoiceId],
    )
  ).rows[0];
  if (!invoice) throw new CrmError("Invoice not found.", 404);
  requireOngoing(invoice.pricing);
  return invoice;
}

const matchInput = z.strictObject({ work_ids: z.array(z.uuid()).max(500) });

/**
 * Makes exactly these lines the work an invoice covers: ticked lines that are
 * still to bill join it, and any it covered before that aren't ticked go back
 * to To bill. Lines of another deal, or on another invoice, are refused. So is
 * an invoice that is left out, and naming lines on a draft or an invoice in
 * another currency. An empty list only frees lines, so it works on those two.
 */
export async function matchWork(
  invoiceId: string,
  input: unknown,
): Promise<{ ok: true }> {
  z.uuid().parse(invoiceId);
  const ids = [...new Set(matchInput.parse(input).work_ids)];
  return withCrmTransaction(async (c, u) => {
    const invoice = await liveInvoice(c, u, invoiceId);
    // Work on an invoice that counts nowhere would be billed nowhere: one that
    // is left out, still a draft, or in a currency other than the deal's.
    if (invoice.left_out)
      throw new CrmError("This invoice is left out. Count it first.", 409);
    // An empty list only frees lines, which is always safe, so work can still
    // be unticked from a draft or an invoice in another currency.
    if (ids.length > 0) {
      if (invoice.status === "DRAFT")
        throw new CrmError(
          "This invoice is still a draft in Wave. Match work once it's approved or sent.",
          409,
        );
      if (invoice.currency !== invoice.deal_currency)
        throw new CrmError(
          `This invoice is in ${invoice.currency}, and this deal's work is in ${invoice.deal_currency}.`,
          409,
        );
    }
    const lines = (
      await c.query<{
        id: string;
        deal_id: string;
        invoice_id: string | null;
        invoice_number: string | null;
      }>(
        `SELECT w.id,w.deal_id,w.invoice_id,i.invoice_number FROM crm_deal_work w
         LEFT JOIN crm_deal_invoices i ON i.user_id=w.user_id AND i.id=w.invoice_id
         WHERE w.user_id=$1 AND w.id=ANY($2::uuid[])`,
        [u, ids],
      )
    ).rows;
    if (lines.length < ids.length) throw new CrmError("Work not found.", 404);
    // The database ties work to an invoice by owner only, so the deal is checked here.
    if (lines.some((line) => line.deal_id !== invoice.deal_id))
      throw new CrmError("That work belongs to another deal.", 409);
    const taken = lines.find(
      (line) => line.invoice_id !== null && line.invoice_id !== invoiceId,
    );
    if (taken) throw alreadyOnInvoice(taken.invoice_number);
    await c.query(
      "UPDATE crm_deal_work SET invoice_id=NULL,updated_at=now() WHERE user_id=$1 AND deal_id=$2 AND invoice_id=$3 AND id<>ALL($4::uuid[])",
      [u, invoice.deal_id, invoiceId, ids],
    );
    await c.query(
      "UPDATE crm_deal_work SET invoice_id=$3,updated_at=now() WHERE user_id=$1 AND deal_id=$2 AND invoice_id IS NULL AND id=ANY($4::uuid[])",
      [u, invoice.deal_id, invoiceId, ids],
    );
    return { ok: true as const };
  });
}

const leftOutInput = z.strictObject({ left_out: z.boolean() });

/**
 * Leaves an invoice out of the deal's numbers, or counts it again. Work matched
 * to an invoice that is left out goes back to To bill; counting it again
 * matches nothing.
 */
export async function setLeftOut(
  invoiceId: string,
  input: unknown,
): Promise<{ ok: true }> {
  z.uuid().parse(invoiceId);
  const { left_out } = leftOutInput.parse(input);
  return withCrmTransaction(async (c, u) => {
    const invoice = await liveInvoice(c, u, invoiceId);
    await c.query(
      "UPDATE crm_deal_invoices SET left_out=$3,updated_at=now() WHERE user_id=$1 AND id=$2",
      [u, invoiceId, left_out],
    );
    if (left_out)
      // The database ties work to an invoice by owner only, so the deal is checked here.
      await c.query(
        "UPDATE crm_deal_work SET invoice_id=NULL,updated_at=now() WHERE user_id=$1 AND deal_id=$2 AND invoice_id=$3",
        [u, invoice.deal_id, invoiceId],
      );
    return { ok: true as const };
  });
}
