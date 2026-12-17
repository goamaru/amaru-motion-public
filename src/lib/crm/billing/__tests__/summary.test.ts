import { beforeEach, describe, expect, it } from "vitest";
import type { DealInvoice, DealWork } from "../../types";
import { countsAsBilled, summarizeBilling } from "../summary";

let seq = 0;
beforeEach(() => {
  seq = 0;
});

/** An invoice with the usual Wave fields; `due` is what is still owed on it. */
function inv(
  date: string,
  total: number,
  due: number,
  status = "PAID",
  extra: Partial<DealInvoice> = {},
): DealInvoice {
  seq += 1;
  return {
    id: `inv-${seq}`,
    deal_id: "deal-1",
    wave_invoice_id: `wave-${seq}`,
    wave_customer_id: "cust-1",
    customer_name: "Crestmoor Medical School",
    invoice_number: String(1000 + seq),
    invoice_date: date,
    due_date: null,
    status,
    currency: "USD",
    total_cents: total,
    paid_cents: total - due,
    due_cents: due,
    view_url: null,
    lines: [],
    left_out: false,
    removed_at: null,
    ...extra,
  };
}

function work(amount: number, invoiceId: string | null = null): DealWork {
  seq += 1;
  return {
    id: `work-${seq}`,
    deal_id: "deal-1",
    worked_on: "2026-10-14",
    description: "Coaching, J. Smith, 1 hr",
    amount_cents: amount,
    currency: "USD",
    rate_name: null,
    quantity: null,
    invoice_id: invoiceId,
    copied_at: null,
  };
}

const TODAY = "2026-10-17";
const sum = (invoices: DealInvoice[], today = TODAY) =>
  summarizeBilling({ currency: "USD", today, work: [], invoices });

describe("summarizeBilling", () => {
  it("starts empty", () => {
    expect(sum([])).toEqual({
      stillOwedCents: 0,
      overdueCount: 0,
      notBilledCents: 0,
      notBilledCount: 0,
      averageMonthlyCents: null,
      averageSince: null,
      billedSoFarCents: 0,
      years: [],
      otherCurrencyIds: [],
    });
  });

  it("groups by invoice date and averages complete months only", () => {
    const aug = inv("2026-08-29", 120000, 0);
    const sep = inv("2026-09-30", 240000, 0);
    const oct = inv("2026-10-09", 120000, 120000, "VIEWED");
    const s = summarizeBilling({
      currency: "USD",
      today: "2026-10-17",
      work: [],
      invoices: [aug, sep, oct],
    });
    expect(s.years).toEqual([
      {
        year: "2026",
        billedCents: 480000,
        owedCents: 120000,
        months: [
          { month: "2026-10", billedCents: 120000, invoiceIds: [oct.id] },
          { month: "2026-09", billedCents: 240000, invoiceIds: [sep.id] },
          { month: "2026-08", billedCents: 120000, invoiceIds: [aug.id] },
        ],
      },
    ]);
    expect(s.averageMonthlyCents).toBe(180000); // Aug + Sep, October still running
    expect(s.averageSince).toBe("2026-08");
    expect(s.stillOwedCents).toBe(120000);
    expect(s.billedSoFarCents).toBe(480000);
  });

  it("counts an empty month as $0 in the average", () => {
    const jul = inv("2026-07-14", 90000, 0);
    const sep = inv("2026-09-02", 210000, 0);
    const s = sum([jul, sep], "2026-10-05");
    // Jul, Aug and Sep are complete; August had no invoice.
    expect(s.averageMonthlyCents).toBe((90000 + 210000) / 3);
    expect(s.averageSince).toBe("2026-07");
    // The empty month is averaged in but not listed.
    expect(s.years[0].months.map((m) => m.month)).toEqual(["2026-09", "2026-07"]);
  });

  it("rounds the average to whole cents", () => {
    // Jul, Aug and Sep are complete, so these are 100000 / 3 and 200000 / 3.
    expect(sum([inv("2026-07-01", 100000, 0)], "2026-10-05").averageMonthlyCents).toBe(33333);
    expect(sum([inv("2026-07-01", 200000, 0)], "2026-10-05").averageMonthlyCents).toBe(66667);
  });

  it("steps month by month across a year end", () => {
    const dec = inv("2025-12-31", 100000, 0);
    const jan = inv("2026-01-01", 200000, 200000, "SENT");
    const s = sum([dec, jan], "2026-03-05");
    // Dec, Jan and Feb are complete: (100000 + 200000) / 3.
    expect(s.averageMonthlyCents).toBe(100000);
    expect(s.averageSince).toBe("2025-12");
  });

  it("shows billed so far before any complete month", () => {
    const s = sum([inv("2026-10-09", 60000, 60000, "SENT")], "2026-10-17");
    expect(s.averageMonthlyCents).toBeNull();
    expect(s.averageSince).toBeNull();
    expect(s.billedSoFarCents).toBe(60000);
  });

  it("leaves a future-dated invoice out of the average but still counts it", () => {
    const aug = inv("2026-08-10", 120000, 0);
    const nov = inv("2026-11-05", 60000, 60000, "SENT");
    const s = sum([aug, nov]);
    expect(s.years.map((y) => y.months.map((m) => m.month))).toEqual([["2026-11", "2026-08"]]);
    expect(s.averageMonthlyCents).toBe(60000); // Aug + Sep, so 120000 / 2
    expect(s.billedSoFarCents).toBe(180000);
    expect(s.stillOwedCents).toBe(60000);
    // With only a future invoice there is no complete month at all.
    expect(sum([nov]).averageMonthlyCents).toBeNull();
    expect(sum([nov]).billedSoFarCents).toBe(60000);
  });

  it("leaves out drafts, left-out and removed invoices", () => {
    const cases: Array<[string, string, Partial<DealInvoice>]> = [
      ["a draft", "DRAFT", {}],
      ["a left-out invoice", "OVERDUE", { left_out: true }],
      ["a removed invoice", "OVERDUE", { removed_at: "2026-10-01T12:00:00Z" }],
    ];
    for (const [name, status, extra] of cases) {
      const s = sum([inv("2026-09-10", 50000, 50000, status, extra)]);
      expect(s.years, name).toEqual([]);
      expect(s.billedSoFarCents, name).toBe(0);
      expect(s.stillOwedCents, name).toBe(0);
      expect(s.overdueCount, name).toBe(0);
      expect(s.averageMonthlyCents, name).toBeNull();
      expect(s.otherCurrencyIds, name).toEqual([]);
    }
  });

  it("fails on a date that isn't a day rather than stepping through months forever", () => {
    // Postgres lets a DATE column hold -infinity.
    expect(() => sum([inv("-infinity", 1000, 0)])).toThrow(/YYYY-MM/);
  });

  it("starts the average at the first invoice that counts", () => {
    const s = sum([
      inv("2026-05-04", 999000, 0, "PAID", { left_out: true }),
      inv("2026-06-04", 999000, 0, "DRAFT"),
      inv("2026-08-10", 120000, 0),
    ]);
    expect(s.averageSince).toBe("2026-08");
    expect(s.averageMonthlyCents).toBe(60000); // Aug + Sep
  });

  it("keeps another currency apart", () => {
    const aug = inv("2026-08-10", 120000, 0);
    const sep = inv("2026-09-10", 240000, 0);
    // Dated before both USD invoices, so it would move the average back to June.
    const cad = inv("2026-06-15", 500000, 500000, "OVERDUE", { currency: "CAD" });
    const base = sum([aug, sep]);
    const s = sum([cad, aug, sep]);
    expect(s.otherCurrencyIds).toEqual([cad.id]);
    // Nothing else moves: not the totals, the years, the average or overdue.
    expect({ ...s, otherCurrencyIds: [] }).toEqual(base);
    // Which side an invoice lands on depends on the deal's currency.
    const asCad = summarizeBilling({
      currency: "CAD",
      today: TODAY,
      work: [],
      invoices: [cad, aug, sep],
    });
    expect(asCad.otherCurrencyIds).toEqual([sep.id, aug.id]);
    expect(asCad.billedSoFarCents).toBe(500000);
    // Only invoices that would count are listed apart.
    const leftOut = inv("2026-09-01", 1000, 1000, "SENT", { currency: "CAD", left_out: true });
    expect(sum([leftOut]).otherCurrencyIds).toEqual([]);
  });

  it("never lets an overpaid invoice lower what's owed", () => {
    const owing = inv("2026-09-15", 80000, 12000, "SENT");
    const s = sum([inv("2026-09-01", 50000, -5000, "OVERPAID"), owing]);
    expect(s.stillOwedCents).toBe(12000);
    expect(s.years[0].owedCents).toBe(12000);
    // A negative amount due owes nothing whatever the status says,
    expect(sum([inv("2026-09-01", 50000, -300, "PAID"), owing]).stillOwedCents).toBe(12000);
    // and an OVERPAID status owes nothing whatever the amount says.
    expect(sum([inv("2026-09-01", 50000, 3000, "OVERPAID"), owing]).stillOwedCents).toBe(12000);
  });

  it("counts overdue invoices", () => {
    const s = sum([
      inv("2026-08-01", 40000, 40000, "OVERDUE"),
      inv("2026-09-01", 40000, 40000, "SENT"),
      inv("2026-09-02", 40000, 40000, "OVERDUE", { left_out: true }),
    ]);
    expect(s.overdueCount).toBe(1);
    expect(s.stillOwedCents).toBe(80000);
  });

  it("sums unbilled work", () => {
    const s = summarizeBilling({
      currency: "USD",
      today: TODAY,
      invoices: [],
      work: [work(15000), work(15000), work(15000, "invoice-x")],
    });
    expect(s.notBilledCents).toBe(30000);
    expect(s.notBilledCount).toBe(2);
  });

  it("splits a Dec 31 and a Jan 1 invoice into two years", () => {
    const dec = inv("2025-12-31", 100000, 0);
    const jan = inv("2026-01-01", 200000, 200000, "SENT");
    const s = sum([dec, jan], "2026-02-10");
    expect(s.years).toEqual([
      {
        year: "2026",
        billedCents: 200000,
        owedCents: 200000,
        months: [{ month: "2026-01", billedCents: 200000, invoiceIds: [jan.id] }],
      },
      {
        year: "2025",
        billedCents: 100000,
        owedCents: 0,
        months: [{ month: "2025-12", billedCents: 100000, invoiceIds: [dec.id] }],
      },
    ]);
  });

  it("lists a month's invoices newest first, whatever order they arrive in", () => {
    const a = inv("2026-09-03", 10000, 0);
    const b = inv("2026-09-20", 20000, 0);
    const c = inv("2026-09-11", 30000, 0);
    const jul = inv("2026-07-04", 40000, 0);
    const given = [a, jul, b, c];
    const s = sum(given);
    expect(s.years[0].months).toEqual([
      { month: "2026-09", billedCents: 60000, invoiceIds: [b.id, c.id, a.id] },
      { month: "2026-07", billedCents: 40000, invoiceIds: [jul.id] },
    ]);
    expect(sum([c, b, jul, a])).toEqual(s);
    expect(given).toEqual([a, jul, b, c]); // the caller's list is left as it was
  });
});

describe("countsAsBilled", () => {
  it("counts every invoice except drafts, left-out and removed ones", () => {
    const statuses = [
      "SAVED", "SENT", "VIEWED", "PARTIAL", "PAID", "OVERPAID", "OVERDUE", "UNPAID",
    ];
    for (const status of statuses) {
      expect(countsAsBilled(inv("2026-09-01", 1, 1, status)), status).toBe(true);
    }
    expect(countsAsBilled(inv("2026-09-01", 1, 1, "DRAFT"))).toBe(false);
    expect(countsAsBilled(inv("2026-09-01", 1, 1, "SENT", { left_out: true }))).toBe(false);
    expect(
      countsAsBilled(inv("2026-09-01", 1, 1, "SENT", { removed_at: "2026-10-01T12:00:00Z" })),
    ).toBe(false);
  });
});
