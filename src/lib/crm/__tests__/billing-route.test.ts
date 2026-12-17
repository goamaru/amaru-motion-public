import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const fns = vi.hoisted(() => ({
  dealBilling: vi.fn(),
  saveRate: vi.fn(),
  removeRate: vi.fn(),
  addWork: vi.fn(),
  editWork: vi.fn(),
  removeWork: vi.fn(),
  markCopied: vi.fn(),
  setWaveCustomers: vi.fn(),
  matchWork: vi.fn(),
  setLeftOut: vi.fn(),
  refreshWaveInvoices: vi.fn(),
  waveStatus: vi.fn(),
  listCustomers: vi.fn(),
  resolveBusinessId: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/crm/store/billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crm/store/billing")>()),
  dealBilling: fns.dealBilling,
  saveRate: fns.saveRate,
  removeRate: fns.removeRate,
  addWork: fns.addWork,
  editWork: fns.editWork,
  removeWork: fns.removeWork,
  markCopied: fns.markCopied,
  setWaveCustomers: fns.setWaveCustomers,
  matchWork: fns.matchWork,
  setLeftOut: fns.setLeftOut,
}));
vi.mock("@/lib/crm/billing/refresh", () => ({
  refreshWaveInvoices: fns.refreshWaveInvoices,
}));
vi.mock("@/lib/crm/billing/status", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crm/billing/status")>()),
  waveStatus: fns.waveStatus,
}));
// The real WaveError stays, so the route can tell one. Only the calls to Wave are replaced.
vi.mock("@/lib/wave/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wave/client")>()),
  listCustomers: fns.listCustomers,
  resolveBusinessId: fns.resolveBusinessId,
}));
import { GET, POST, PATCH, DELETE } from "@/app/api/crm/[[...path]]/route";
import type { WaveStatus } from "@/lib/crm/billing/status";
import {
  CrmError,
  type DealBilling,
  type DealRate,
  type DealWork,
} from "@/lib/crm/types";
import {
  WaveError,
  type WaveCustomer,
  type WaveErrorKind,
} from "@/lib/wave/client";

const owner = "00000000-0000-4000-8000-0000000000aa";
const deal = "11111111-1111-4111-8111-111111111111";
const rate = "22222222-2222-4222-8222-222222222222";
const work = "33333333-3333-4333-8333-333333333333";
const otherWork = "44444444-4444-4444-8444-444444444444";
const invoice = "55555555-5555-4555-8555-555555555555";
// 9:05 in New York.
const NOW = Date.parse("2026-10-17T13:05:00Z");

type Name = keyof typeof fns;
type Method = "GET" | "POST" | "PATCH" | "DELETE";
const handlers = { GET, POST, PATCH, DELETE };

// What each function answers, as the real one shapes it. Told apart where they can
// be, so an answer from the wrong function shows.
const ok = { ok: true };
const rateRow: DealRate = {
  id: rate,
  deal_id: deal,
  name: "Coaching",
  amount_cents: 15000,
  unit: "hour",
};
const workRow: DealWork = {
  id: work,
  deal_id: deal,
  worked_on: "2026-10-12",
  description: "Strategy call",
  amount_cents: 22500,
  currency: "USD",
  rate_name: "Coaching",
  quantity: "1.50",
  invoice_id: null,
  copied_at: null,
};
const billing: DealBilling = {
  rates: [rateRow],
  work: [workRow],
  invoices: [],
  links: [],
  summary: {
    stillOwedCents: 0,
    overdueCount: 0,
    notBilledCents: 22500,
    notBilledCount: 1,
    averageMonthlyCents: null,
    averageSince: null,
    billedSoFarCents: 0,
    years: [],
    otherCurrencyIds: [],
  },
};
const status: WaveStatus = {
  connected: true,
  checkedAt: "2026-10-17T14:42:00.000Z",
  business: { id: "biz-amaru", name: "Amaru" },
  businesses: [{ id: "biz-amaru", name: "Amaru" }],
  error: null,
};
const customers: WaveCustomer[] = [
  { id: "cust-crestmoor", name: "Crestmoor Business School", email: "ap@hbs.test" },
  { id: "cust-quera", name: "QuEra", email: null },
];
const replies: Record<Name, unknown> = {
  dealBilling: billing,
  saveRate: rateRow,
  removeRate: ok,
  addWork: workRow,
  editWork: { ...workRow, amount_cents: 30000 },
  removeWork: ok,
  markCopied: ok,
  setWaveCustomers: ok,
  matchWork: ok,
  setLeftOut: ok,
  refreshWaveInvoices: { checked: 1, failed: 0, blocked: null },
  waveStatus: status,
  listCustomers: customers,
  resolveBusinessId: "biz-amaru",
};

// What each request sends. The route has to pass it on whole.
const rateBody = { name: "Coaching", amount_cents: 15000, unit: "hour" };
const workBody = {
  worked_on: "2026-10-12",
  description: "Strategy call",
  amount_cents: 22500,
  rate_name: "Coaching",
  quantity: "1.50",
};
const workPatch = { amount_cents: 30000 };
const customersBody = {
  customers: [
    {
      id: "cust-crestmoor",
      name: "Crestmoor Business School",
      email: "ap@hbs.test",
    },
  ],
};

interface Row {
  name: string;
  method: Method;
  path: string;
  body?: unknown;
  /** Each call the route makes, by function. Anything not listed must not be called. */
  calls: Partial<Record<Name, unknown[][]>>;
  /** The function whose answer the route sends back. */
  answers: Name;
}
const rows: Row[] = [
  {
    name: "GET deals/:id/billing",
    method: "GET",
    path: `deals/${deal}/billing`,
    calls: { dealBilling: [[deal]] },
    answers: "dealBilling",
  },
  {
    name: "POST deals/:id/rates",
    method: "POST",
    path: `deals/${deal}/rates`,
    body: rateBody,
    calls: { saveRate: [[deal, rateBody]] },
    answers: "saveRate",
  },
  {
    name: "DELETE rates/:id",
    method: "DELETE",
    path: `rates/${rate}`,
    calls: { removeRate: [[rate]] },
    answers: "removeRate",
  },
  {
    name: "POST deals/:id/work",
    method: "POST",
    path: `deals/${deal}/work`,
    body: workBody,
    calls: { addWork: [[deal, workBody]] },
    answers: "addWork",
  },
  {
    name: "PATCH work/:id",
    method: "PATCH",
    path: `work/${work}`,
    body: workPatch,
    calls: { editWork: [[work, workPatch]] },
    answers: "editWork",
  },
  {
    name: "DELETE work/:id",
    method: "DELETE",
    path: `work/${work}`,
    calls: { removeWork: [[work]] },
    answers: "removeWork",
  },
  {
    name: "POST deals/:id/copied",
    method: "POST",
    path: `deals/${deal}/copied`,
    body: { work_ids: [work, otherWork] },
    calls: { markCopied: [[deal, [work, otherWork]]] },
    answers: "markCopied",
  },
  {
    name: "POST deals/:id/wave-customers",
    method: "POST",
    path: `deals/${deal}/wave-customers`,
    body: customersBody,
    calls: { setWaveCustomers: [[deal, customersBody]] },
    answers: "setWaveCustomers",
  },
  {
    name: "POST deals/:id/wave-refresh",
    method: "POST",
    path: `deals/${deal}/wave-refresh`,
    calls: {
      refreshWaveInvoices: [
        [
          {
            dealId: deal,
            deadline: NOW + 60_000,
            signal: expect.any(AbortSignal),
          },
        ],
      ],
      dealBilling: [[deal]],
    },
    answers: "dealBilling",
  },
  {
    name: "POST invoices/:id/match",
    method: "POST",
    path: `invoices/${invoice}/match`,
    body: { work_ids: [work, otherWork] },
    calls: { matchWork: [[invoice, { work_ids: [work, otherWork] }]] },
    answers: "matchWork",
  },
  {
    name: "POST invoices/:id/left-out",
    method: "POST",
    path: `invoices/${invoice}/left-out`,
    body: { left_out: true },
    calls: { setLeftOut: [[invoice, { left_out: true }]] },
    answers: "setLeftOut",
  },
  {
    name: "GET wave/status",
    method: "GET",
    path: "wave/status",
    calls: { waveStatus: [[]] },
    answers: "waveStatus",
  },
  {
    name: "GET wave/customers",
    method: "GET",
    path: "wave/customers",
    // The business is looked up with no arguments, and its answer is the one asked for.
    calls: { resolveBusinessId: [[]], listCustomers: [["biz-amaru"]] },
    answers: "listCustomers",
  },
];

// The plain words for each kind of Wave failure, as spec 6.4 and R18 give them.
const copy: Record<WaveErrorKind, string> = {
  no_token: "Connect Wave in Settings to bring in invoices.",
  rejected: "Wave turned down the saved key. Paste a new one in Settings.",
  unavailable: "Wave didn't answer at 9:05.",
  not_found:
    "One Wave customer no longer exists. Review the connected customers.",
  choose_business: "Choose your Wave business in CRM Settings.",
};

function send(method: Method, path: string, body?: unknown) {
  const request = new Request(`https://motion.test/api/crm/${path}`, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = handlers[method](request, {
    params: Promise.resolve({ path: path.split("/") }),
  });
  return { request, response };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  auth.mockReset();
  auth.mockResolvedValue({ user: { id: owner } });
  for (const [name, fn] of Object.entries(fns)) {
    fn.mockReset();
    fn.mockResolvedValue(replies[name as Name]);
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("routes each billing endpoint to its store function", () => {
  it.each(rows)("$name", async (row) => {
    const response = await send(row.method, row.path, row.body).response;
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(replies[row.answers]);
    for (const [name, fn] of Object.entries(fns))
      expect(fn.mock.calls, name).toEqual(row.calls[name as Name] ?? []);
  });
});

describe("refuses a signed-out request", () => {
  it.each(rows)("$name", async (row) => {
    auth.mockResolvedValue(null);
    const response = await send(row.method, row.path, row.body).response;
    expect(response.status).toBe(401);
    for (const [name, fn] of Object.entries(fns))
      expect(fn, name).not.toHaveBeenCalled();
  });
});

describe("a Wave error", () => {
  it("answers a Wave error with its plain message and kind, never the token", async () => {
    const token = "wave-token-SECRET-4f2a";
    const quiet = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {}),
    );
    for (const kind of Object.keys(copy) as WaveErrorKind[]) {
      // The detail is where a careless message would carry the token.
      fns.resolveBusinessId.mockRejectedValueOnce(
        new WaveError(kind, `Bearer ${token}`),
      );
      const response = await send("GET", "wave/customers").response;
      const text = await response.text();
      expect(response.status, kind).toBe(502);
      expect(JSON.parse(text), kind).toEqual({ error: copy[kind], kind });
      expect(text, kind).not.toContain(token);
    }
    expect(fns.listCustomers).not.toHaveBeenCalled();
    for (const spy of quiet) expect(spy).not.toHaveBeenCalled();
  });

  it("answers one from the customer list the same way", async () => {
    fns.listCustomers.mockRejectedValue(new WaveError("rejected"));
    const response = await send("GET", "wave/customers").response;
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: copy.rejected,
      kind: "rejected",
    });
  });

  it("words an outage with the New York time, 10:42 in winter", async () => {
    vi.setSystemTime(new Date("2026-01-15T15:42:00Z"));
    fns.resolveBusinessId.mockRejectedValue(new WaveError("unavailable"));
    const response = await send("GET", "wave/customers").response;
    expect(await response.json()).toEqual({
      error: "Wave didn't answer at 10:42.",
      kind: "unavailable",
    });
  });

  it("words an outage with the time it happened, not when the request began", async () => {
    fns.resolveBusinessId.mockImplementation(async () => {
      vi.setSystemTime(Date.parse("2026-10-17T13:06:20Z"));
      throw new WaveError("unavailable");
    });
    const response = await send("GET", "wave/customers").response;
    expect((await response.json()).error).toBe("Wave didn't answer at 9:06.");
  });

  it("leaves other errors as they were", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    fns.saveRate.mockRejectedValue(
      new CrmError("Make this deal ongoing first.", 409),
    );
    const refused = await send("POST", `deals/${deal}/rates`, rateBody)
      .response;
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: "Make this deal ongoing first.",
    });

    fns.dealBilling.mockRejectedValue(new Error("connection lost"));
    const broken = await send("GET", `deals/${deal}/billing`).response;
    expect(broken.status).toBe(500);
    expect(await broken.json()).toEqual({
      error:
        "CRM could not complete this request. Try again; your saved records remain available.",
    });
    expect(logged).toHaveBeenCalledWith("[crm] request failed", {
      code: "crm_error",
    });
  });
});

describe("Wave refresh", () => {
  it("answers with the billing read after the refresh, not before", async () => {
    await send("POST", `deals/${deal}/wave-refresh`).response;
    expect(fns.refreshWaveInvoices.mock.invocationCallOrder[0]).toBeLessThan(
      fns.dealBilling.mock.invocationCallOrder[0],
    );
  });

  it("hands Wave work the request's own signal", async () => {
    const { request, response } = send("POST", `deals/${deal}/wave-refresh`);
    await response;
    expect(fns.refreshWaveInvoices.mock.calls[0][0].signal).toBe(
      request.signal,
    );
  });

  it("still answers with the billing when a customer could not be read", async () => {
    fns.refreshWaveInvoices.mockResolvedValue({
      checked: 0,
      failed: 1,
      blocked: null,
    });
    const response = await send("POST", `deals/${deal}/wave-refresh`).response;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(billing);
  });

  it.each(["no_token", "choose_business"] as const)(
    "says why when Wave isn't set up (%s), instead of answering as if it refreshed",
    async (blocked) => {
      fns.refreshWaveInvoices.mockResolvedValue({
        checked: 0,
        failed: 0,
        blocked,
      });
      const response = await send("POST", `deals/${deal}/wave-refresh`)
        .response;
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: copy[blocked],
        kind: blocked,
      });
      expect(fns.dealBilling).not.toHaveBeenCalled();
    },
  );

  // Without a deal, the refresh would read every customer that is due.
  it.each([
    ["not a uuid", "deals/not-a-uuid/wave-refresh"],
    ["an empty id", "deals//wave-refresh"],
  ])("never refreshes every customer for %s", async (_what, path) => {
    const response = await send("POST", path).response;
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(fns.refreshWaveInvoices).not.toHaveBeenCalled();
    expect(fns.dealBilling).not.toHaveBeenCalled();
  });
});

describe("what the route checks itself", () => {
  it.each<[string, unknown]>([
    ["no body at all", null],
    ["no work_ids", {}],
    ["an id that isn't a uuid", { work_ids: ["not-a-uuid"] }],
    ["a field it doesn't know", { work_ids: [work], more: 1 }],
  ])("refuses to mark work copied with %s", async (_what, body) => {
    const response = await send("POST", `deals/${deal}/copied`, body).response;
    expect(response.status).toBe(400);
    expect(fns.markCopied).not.toHaveBeenCalled();
  });

  // Only these three take PATCH or DELETE. Anything else must not reach a store function.
  it.each<[Method, string]>([
    ["POST", `rates/${rate}`],
    ["GET", `rates/${rate}`],
    ["PATCH", `rates/${rate}`],
    ["POST", `work/${work}`],
    ["GET", `work/${work}`],
    ["DELETE", `deals/${deal}/rates`],
    ["PATCH", `deals/${deal}/work`],
    ["DELETE", `deals/${deal}/copied`],
    ["GET", `invoices/${invoice}/match`],
    ["PATCH", `invoices/${invoice}/left-out`],
    ["DELETE", `invoices/${invoice}/match`],
    ["POST", "wave/status"],
    ["POST", "wave/customers"],
  ])("does not run %s %s", async (method, path) => {
    const body = method === "GET" ? undefined : {};
    const response = await send(method, path, body).response;
    expect([404, 405]).toContain(response.status);
    for (const [name, fn] of Object.entries(fns))
      expect(fn, name).not.toHaveBeenCalled();
  });
});
