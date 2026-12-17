import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  due: vi.fn(),
  deal: vi.fn(),
  apply: vi.fn(),
  record: vi.fn(),
  resolveBusinessId: vi.fn(),
  listInvoices: vi.fn(),
}));
// The saved key is read from settings, which would open the database. Nothing here reads it.
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn() }));
vi.mock("@/lib/crm/store/billing", () => ({
  dueWaveCustomers: mocks.due,
  dealBilling: mocks.deal,
  applyWaveInvoices: mocks.apply,
  recordWaveError: mocks.record,
}));
// The real WaveError, with no way to reach Wave.
vi.mock("@/lib/wave/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wave/client")>()),
  resolveBusinessId: mocks.resolveBusinessId,
  listInvoices: mocks.listInvoices,
}));
import { WaveError, type WaveInvoice } from "@/lib/wave/client";
import { liveWaveApi, refreshWaveInvoices, type WaveApi } from "../refresh";

const NOW = new Date("2026-10-17T14:17:04.000Z");
// When the last poll was, less the ten minutes of overlap dueWaveCustomers allows.
const SINCE = "2026-10-17T13:07:09.000Z";

/** A customer dueWaveCustomers says to check: an hourly poll, or the daily full one. */
const due = (customerId: string, full = false) => ({
  customer_id: customerId,
  deal_id: "deal-1",
  full,
  since: SINCE,
});

const link = (customerId: string) => ({
  customer_id: customerId,
  customer_name: `Customer ${customerId}`,
  last_good_at: null,
  last_error: null,
  last_error_at: null,
});

const invoice = (customerId: string): WaveInvoice => ({
  id: `inv-${customerId}`,
  invoiceNumber: "1023",
  invoiceDate: "2026-09-30",
  dueDate: "2026-10-30",
  status: "SENT",
  currency: "USD",
  totalCents: 60000,
  paidCents: 0,
  dueCents: 60000,
  viewUrl: null,
  modifiedAt: "2026-10-01T12:00:00.000Z",
  customer: { id: customerId, name: `Customer ${customerId}` },
  lines: [{ description: "Coaching", quantity: "4", totalCents: 60000 }],
});

/** A Wave with one business and one invoice for every customer. */
function fakeApi() {
  return {
    businessId: vi.fn<WaveApi["businessId"]>(async () => "biz-amaru"),
    invoices: vi.fn<WaveApi["invoices"]>(async (_businessId, customerId) => [invoice(customerId)]),
  };
}

const inFourMinutes = () => Date.now() + 240_000;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mocks.due.mockResolvedValue([]);
  mocks.apply.mockResolvedValue({ upserted: 1, removed: 0 });
  mocks.record.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("refreshWaveInvoices", () => {
  it("refreshes only due customers, with the overlap", async () => {
    mocks.due.mockResolvedValue([due("cust-1"), due("cust-2", true)]);
    const api = fakeApi();

    const result = await refreshWaveInvoices({ deadline: inFourMinutes(), api });

    expect(result).toEqual({ checked: 2, failed: 0, blocked: null });
    expect(mocks.due).toHaveBeenCalledTimes(1);
    expect(mocks.due).toHaveBeenCalledWith(NOW);
    expect(mocks.deal).not.toHaveBeenCalled();
    expect(api.businessId).toHaveBeenCalledTimes(1);
    // The hourly poll asks for changes since the overlap; the daily one asks for everything.
    expect(api.invoices.mock.calls).toEqual([
      ["biz-amaru", "cust-1", SINCE],
      ["biz-amaru", "cust-2", null],
    ]);
    expect(mocks.apply.mock.calls).toEqual([
      ["cust-1", [invoice("cust-1")], "changes"],
      ["cust-2", [invoice("cust-2")], "full"],
    ]);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("a deal's Refresh does a full refresh even when nothing is due", async () => {
    mocks.due.mockResolvedValue([]);
    mocks.deal.mockResolvedValue({ links: [link("cust-1"), link("cust-2")] });
    const api = fakeApi();

    const result = await refreshWaveInvoices({ dealId: "deal-1", deadline: inFourMinutes(), api });

    expect(result).toEqual({ checked: 2, failed: 0, blocked: null });
    expect(mocks.deal).toHaveBeenCalledWith("deal-1");
    expect(mocks.due).not.toHaveBeenCalled();
    expect(api.invoices.mock.calls).toEqual([
      ["biz-amaru", "cust-1", null],
      ["biz-amaru", "cust-2", null],
    ]);
    expect(mocks.apply.mock.calls).toEqual([
      ["cust-1", [invoice("cust-1")], "full"],
      ["cust-2", [invoice("cust-2")], "full"],
    ]);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("takes an empty deal id for a deal, not for no deal", async () => {
    // A blank id must not turn a deal's Refresh into a run over every customer
    // that is due: it asks for that deal, which has no customers.
    mocks.deal.mockResolvedValue({ links: [] });
    mocks.due.mockResolvedValue([due("cust-1")]);
    const api = fakeApi();

    const result = await refreshWaveInvoices({ dealId: "", deadline: inFourMinutes(), api });

    expect(result).toEqual({ checked: 0, failed: 0, blocked: null });
    expect(mocks.deal).toHaveBeenCalledWith("");
    expect(mocks.due).not.toHaveBeenCalled();
    expect(api.invoices).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("a rejected key, an outage or a missing customer records the error and keeps the rows", async () => {
    for (const kind of ["rejected", "unavailable", "not_found"] as const) {
      vi.clearAllMocks();
      mocks.due.mockResolvedValue([due("cust-1", true), due("cust-2")]);
      const api = fakeApi();
      api.invoices.mockImplementation(async (_businessId, customerId) => {
        if (customerId === "cust-1") throw new WaveError(kind);
        return [invoice(customerId)];
      });

      const result = await refreshWaveInvoices({ deadline: inFourMinutes(), api });

      // The first customer fails and the next is still checked.
      expect(result, kind).toEqual({ checked: 1, failed: 1, blocked: null });
      expect(mocks.record.mock.calls, kind).toEqual([["cust-1", kind]]);
      // Applying even an empty list as "full" would remove the failed customer's invoices,
      // so nothing at all is applied for it.
      expect(mocks.apply.mock.calls, kind).toEqual([["cust-2", [invoice("cust-2")], "changes"]]);
    }
  });

  it("the key now belongs to another Wave account: its customers are not found, and the invoices stay", async () => {
    // Review Focus 5. A deal's Refresh asks for the full list of each customer. For one the
    // account doesn't have, Wave says not found, or lists nothing and listInvoices then finds
    // the customer missing, so what arrives here is the error and never an empty list.
    mocks.deal.mockResolvedValue({ links: [link("cust-1"), link("cust-2")] });
    const api = fakeApi();
    api.invoices.mockRejectedValue(new WaveError("not_found"));

    const result = await refreshWaveInvoices({ dealId: "deal-1", deadline: inFourMinutes(), api });

    expect(result).toEqual({ checked: 0, failed: 2, blocked: null });
    expect(mocks.record.mock.calls).toEqual([
      ["cust-1", "not_found"],
      ["cust-2", "not_found"],
    ]);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it.each(["rejected", "unavailable", "not_found"] as const)(
    "when Wave can't say which business (%s), every customer it would have checked gets that error",
    async (kind) => {
      const api = fakeApi();
      api.businessId.mockRejectedValue(new WaveError(kind));

      // A run for whatever is due...
      mocks.due.mockResolvedValue([due("cust-1", true), due("cust-2"), due("cust-3")]);
      expect(await refreshWaveInvoices({ deadline: inFourMinutes(), api })).toEqual({
        checked: 0,
        failed: 3,
        blocked: null,
      });
      expect(mocks.record.mock.calls).toEqual([
        ["cust-1", kind],
        ["cust-2", kind],
        ["cust-3", kind],
      ]);

      // ...and a deal's Refresh.
      mocks.record.mockClear();
      mocks.deal.mockResolvedValue({ links: [link("cust-4"), link("cust-5")] });
      expect(
        await refreshWaveInvoices({ dealId: "deal-1", deadline: inFourMinutes(), api }),
      ).toEqual({ checked: 0, failed: 2, blocked: null });
      expect(mocks.record.mock.calls).toEqual([
        ["cust-4", kind],
        ["cust-5", kind],
      ]);

      expect(api.invoices).not.toHaveBeenCalled();
      expect(mocks.apply).not.toHaveBeenCalled();
    },
  );

  it.each(["no_token", "choose_business"] as const)(
    "%s ends the run as blocked and records nothing",
    async (kind) => {
      const api = fakeApi();
      api.businessId.mockRejectedValue(new WaveError(kind));

      mocks.due.mockResolvedValue([due("cust-1"), due("cust-2")]);
      expect(await refreshWaveInvoices({ deadline: inFourMinutes(), api })).toEqual({
        checked: 0,
        failed: 0,
        blocked: kind,
      });
      mocks.deal.mockResolvedValue({ links: [link("cust-1")] });
      expect(
        await refreshWaveInvoices({ dealId: "deal-1", deadline: inFourMinutes(), api }),
      ).toEqual({ checked: 0, failed: 0, blocked: kind });

      expect(mocks.record).not.toHaveBeenCalled();
      expect(mocks.apply).not.toHaveBeenCalled();
      expect(api.invoices).not.toHaveBeenCalled();
    },
  );

  it("a key that goes missing part way ends the run as blocked, keeping what was done", async () => {
    mocks.due.mockResolvedValue([due("cust-1"), due("cust-2"), due("cust-3")]);
    const api = fakeApi();
    api.invoices.mockImplementation(async (_businessId, customerId) => {
      if (customerId === "cust-2") throw new WaveError("no_token");
      return [invoice(customerId)];
    });

    expect(await refreshWaveInvoices({ deadline: inFourMinutes(), api })).toEqual({
      checked: 1,
      failed: 0,
      blocked: "no_token",
    });
    expect(api.invoices.mock.calls.map((call) => call[1])).toEqual(["cust-1", "cust-2"]);
    expect(mocks.apply.mock.calls).toEqual([["cust-1", [invoice("cust-1")], "changes"]]);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("stops starting customers near the deadline", async () => {
    const deadline = Date.now() + 100_000;
    mocks.due.mockResolvedValue([due("cust-1"), due("cust-2"), due("cust-3"), due("cust-4")]);
    // The clock stands at 15.001 s before the deadline when the first customer is done, and at
    // exactly 15 s when the second is. The first leaves room to start another; the second doesn't.
    const finished = [deadline - 15_001, deadline - 15_000];
    const api = fakeApi();
    api.invoices.mockImplementation(async (_businessId, customerId) => {
      vi.setSystemTime(finished.shift()!);
      return [invoice(customerId)];
    });

    const result = await refreshWaveInvoices({ deadline, api });

    expect(result).toEqual({ checked: 2, failed: 0, blocked: null });
    expect(api.invoices.mock.calls.map((call) => call[1])).toEqual(["cust-1", "cust-2"]);
    expect(mocks.apply).toHaveBeenCalledTimes(2);
    // Customers left unchecked are not failures.
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("starts no customer, and asks Wave nothing, when the deadline is already near", async () => {
    mocks.due.mockResolvedValue([due("cust-1")]);
    const api = fakeApi();

    const result = await refreshWaveInvoices({ deadline: Date.now() + 15_000, api });

    expect(result).toEqual({ checked: 0, failed: 0, blocked: null });
    expect(api.businessId).not.toHaveBeenCalled();
    expect(api.invoices).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("asks Wave nothing when there is nothing to check", async () => {
    const api = fakeApi();
    mocks.due.mockResolvedValue([]);
    expect(await refreshWaveInvoices({ deadline: inFourMinutes(), api })).toEqual({
      checked: 0,
      failed: 0,
      blocked: null,
    });

    mocks.deal.mockResolvedValue({ links: [] });
    expect(
      await refreshWaveInvoices({ dealId: "deal-1", deadline: inFourMinutes(), api }),
    ).toEqual({ checked: 0, failed: 0, blocked: null });

    expect(api.businessId).not.toHaveBeenCalled();
    expect(api.invoices).not.toHaveBeenCalled();
  });

  it("starts no further customer once its signal has aborted, and doesn't blame Wave for a cancel", async () => {
    mocks.due.mockResolvedValue([due("cust-1"), due("cust-2")]);

    // Already aborted: nothing is asked of Wave.
    let api = fakeApi();
    expect(
      await refreshWaveInvoices({ deadline: inFourMinutes(), signal: AbortSignal.abort(), api }),
    ).toEqual({ checked: 0, failed: 0, blocked: null });
    expect(api.businessId).not.toHaveBeenCalled();

    // Aborted while a customer's invoices arrive: that one is done, the next isn't started.
    let controller = new AbortController();
    api = fakeApi();
    api.invoices.mockImplementationOnce(async (_businessId, customerId) => {
      controller.abort();
      return [invoice(customerId)];
    });
    expect(
      await refreshWaveInvoices({ deadline: inFourMinutes(), signal: controller.signal, api }),
    ).toEqual({ checked: 1, failed: 0, blocked: null });
    expect(api.invoices).toHaveBeenCalledTimes(1);

    // Aborted during a call, which then fails as the client does for a cancel ("unavailable"):
    // that is ours, not Wave's, so no error is recorded for the customer.
    controller = new AbortController();
    api = fakeApi();
    api.invoices.mockImplementationOnce(async () => {
      controller.abort();
      throw new WaveError("unavailable", "cancelled");
    });
    expect(
      await refreshWaveInvoices({ deadline: inFourMinutes(), signal: controller.signal, api }),
    ).toEqual({ checked: 0, failed: 0, blocked: null });
    expect(api.invoices).toHaveBeenCalledTimes(1);

    // The same while the business is being found.
    controller = new AbortController();
    api = fakeApi();
    api.businessId.mockImplementation(async () => {
      controller.abort();
      throw new WaveError("unavailable", "cancelled");
    });
    expect(
      await refreshWaveInvoices({ deadline: inFourMinutes(), signal: controller.signal, api }),
    ).toEqual({ checked: 0, failed: 0, blocked: null });
    expect(api.invoices).not.toHaveBeenCalled();

    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.apply).toHaveBeenCalledTimes(1);
  });

  it("doesn't record an error that isn't Wave's, and ends the run with it", async () => {
    mocks.due.mockResolvedValue([due("cust-1"), due("cust-2")]);

    // The store failing on one customer.
    let api = fakeApi();
    mocks.apply.mockRejectedValueOnce(new Error("database is down"));
    await expect(refreshWaveInvoices({ deadline: inFourMinutes(), api })).rejects.toThrow(
      "database is down",
    );
    expect(api.invoices).toHaveBeenCalledTimes(1);

    // A bug in what reads Wave.
    api = fakeApi();
    api.invoices.mockRejectedValue(new TypeError("x is undefined"));
    await expect(refreshWaveInvoices({ deadline: inFourMinutes(), api })).rejects.toThrow(
      "x is undefined",
    );

    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("lets the store refuse a deal that can't be refreshed, before asking Wave anything", async () => {
    mocks.deal.mockRejectedValue(new Error("Deal not found."));
    const api = fakeApi();

    await expect(
      refreshWaveInvoices({ dealId: "deal-gone", deadline: inFourMinutes(), api }),
    ).rejects.toThrow("Deal not found.");
    expect(api.businessId).not.toHaveBeenCalled();
  });

  it("uses the live Wave, with its own signal, when no api is given", async () => {
    const controller = new AbortController();
    mocks.due.mockResolvedValue([due("cust-1")]);
    mocks.resolveBusinessId.mockResolvedValue("biz-amaru");
    mocks.listInvoices.mockResolvedValue([invoice("cust-1")]);

    const result = await refreshWaveInvoices({
      deadline: inFourMinutes(),
      signal: controller.signal,
    });

    expect(result).toEqual({ checked: 1, failed: 0, blocked: null });
    expect(mocks.resolveBusinessId).toHaveBeenCalledTimes(1);
    expect(mocks.resolveBusinessId.mock.calls[0][0].signal).toBe(controller.signal);
    expect(mocks.listInvoices).toHaveBeenCalledTimes(1);
    const [businessId, customerId, opts, wave] = mocks.listInvoices.mock.calls[0];
    expect([businessId, customerId, opts]).toEqual([
      "biz-amaru",
      "cust-1",
      { modifiedAfter: SINCE },
    ]);
    expect(wave.signal).toBe(controller.signal);
  });
});

describe("liveWaveApi", () => {
  it("hands its signal to every Wave call, and asks for changes only when given a time", async () => {
    const controller = new AbortController();
    const api = liveWaveApi(controller.signal);
    mocks.resolveBusinessId.mockResolvedValue("biz-amaru");
    mocks.listInvoices.mockResolvedValue([invoice("cust-1")]);

    expect(await api.businessId()).toBe("biz-amaru");
    expect(await api.invoices("biz-amaru", "cust-1", SINCE)).toEqual([invoice("cust-1")]);
    expect(await api.invoices("biz-amaru", "cust-1", null)).toEqual([invoice("cust-1")]);

    expect(mocks.resolveBusinessId.mock.calls[0][0].signal).toBe(controller.signal);
    const [changes, everything] = mocks.listInvoices.mock.calls;
    expect(changes.slice(0, 3)).toEqual(["biz-amaru", "cust-1", { modifiedAfter: SINCE }]);
    expect(everything.slice(0, 3)).toStrictEqual(["biz-amaru", "cust-1", {}]);
    expect(changes[3].signal).toBe(controller.signal);
    expect(everything[3].signal).toBe(controller.signal);
  });

  it("works without a signal", async () => {
    mocks.resolveBusinessId.mockResolvedValue("biz-amaru");
    await liveWaveApi().businessId();
    expect(mocks.resolveBusinessId.mock.calls[0][0].signal).toBeUndefined();
  });
});
