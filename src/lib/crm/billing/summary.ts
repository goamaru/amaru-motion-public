import type { BillingSummary, DealInvoice, DealWork } from "../types";

/**
 * Whether an invoice counts toward its deal's numbers: not a draft, not left out
 * by the user, and still listed in Wave. SAVED (approved, not yet sent) counts.
 */
export function countsAsBilled(i: DealInvoice): boolean {
  return i.status !== "DRAFT" && !i.left_out && i.removed_at === null;
}

/** An overpaid invoice owes nothing, and never cancels what another invoice owes. */
function owedCents(i: DealInvoice): number {
  return i.status === "OVERPAID" ? 0 : Math.max(0, i.due_cents);
}

/** Newest invoice date first. A YYYY-MM-DD day sorts correctly as plain text. */
function newestFirst(a: DealInvoice, b: DealInvoice): number {
  if (a.invoice_date === b.invoice_date) return 0;
  return a.invoice_date < b.invoice_date ? 1 : -1;
}

/** The month after a YYYY-MM, worked out on the text so no Date or time zone is involved. */
function nextMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const number = Number(month.slice(5, 7));
  const [y, m] = number === 12 ? [year + 1, 1] : [year, number + 1];
  const next = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
  // Stepping always moves forward. If it doesn't, the text was not a month, and
  // monthsBefore would otherwise loop for ever.
  if (next <= month) throw new Error(`Cannot step past "${month}": not a YYYY-MM month.`);
  return next;
}

/** Every month from `first` up to, but not including, `end` (both YYYY-MM). */
function monthsBefore(end: string, first: string): string[] {
  const months: string[] = [];
  for (let month = first; month < end; month = nextMonth(month)) months.push(month);
  return months;
}

/**
 * Every number the billing screens show for one deal. Pure: it reads only its
 * input, so a screen, the board card and the tests all see the same figures.
 *
 * An invoice belongs to the month and year of its invoice date, which is read
 * from the text and never parsed into a Date. Invoices in another currency are
 * listed apart in `otherCurrencyIds` and never summed in. `today` is YYYY-MM-DD.
 */
export function summarizeBilling(input: {
  currency: string;
  invoices: DealInvoice[];
  work: DealWork[];
  today: string;
}): BillingSummary {
  // Sorted once, newest first (invoices dated the same day keep the order they
  // came in), so grouping gives newest-first years, months and invoices
  // whatever order the rows arrive in. `filter` copies, so the caller's list
  // is left alone.
  const counted = input.invoices.filter(countsAsBilled).sort(newestFirst);
  const mine = counted.filter((i) => i.currency === input.currency);

  const years: BillingSummary["years"] = [];
  const billedByMonth = new Map<string, number>();
  let billedSoFarCents = 0;
  let stillOwedCents = 0;
  let overdueCount = 0;
  for (const i of mine) {
    const month = i.invoice_date.slice(0, 7);
    const year = month.slice(0, 4);
    const owed = owedCents(i);
    // Newest first, so an invoice is in the last year and month listed or starts a new one.
    let thisYear = years.at(-1);
    if (thisYear?.year !== year) {
      thisYear = { year, billedCents: 0, owedCents: 0, months: [] };
      years.push(thisYear);
    }
    let thisMonth = thisYear.months.at(-1);
    if (thisMonth?.month !== month) {
      thisMonth = { month, billedCents: 0, invoiceIds: [] };
      thisYear.months.push(thisMonth);
    }
    thisYear.billedCents += i.total_cents;
    thisYear.owedCents += owed;
    thisMonth.billedCents += i.total_cents;
    thisMonth.invoiceIds.push(i.id);
    billedByMonth.set(month, thisMonth.billedCents);
    billedSoFarCents += i.total_cents;
    stillOwedCents += owed;
    if (i.status === "OVERDUE") overdueCount += 1;
  }

  // The average runs over complete months: from the first counted invoice's
  // month up to the month before today's. A month with no invoice counts as $0,
  // and the month still running is left out.
  let averageMonthlyCents: number | null = null;
  let averageSince: string | null = null;
  const firstMonth = mine.at(-1)?.invoice_date.slice(0, 7);
  if (firstMonth !== undefined) {
    const complete = monthsBefore(input.today.slice(0, 7), firstMonth);
    if (complete.length > 0) {
      const billed = complete.reduce((sum, month) => sum + (billedByMonth.get(month) ?? 0), 0);
      averageMonthlyCents = Math.round(billed / complete.length);
      averageSince = firstMonth;
    }
  }

  const toBill = input.work.filter((w) => w.invoice_id === null);
  return {
    stillOwedCents,
    overdueCount,
    notBilledCents: toBill.reduce((sum, w) => sum + w.amount_cents, 0),
    notBilledCount: toBill.length,
    averageMonthlyCents,
    averageSince,
    billedSoFarCents,
    years,
    otherCurrencyIds: counted.filter((i) => i.currency !== input.currency).map((i) => i.id),
  };
}
