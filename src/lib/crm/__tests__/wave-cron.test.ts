import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  schema: vi.fn(),
  asUser: vi.fn(),
  refresh: vi.fn(),
  principal: "",
}));
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query } }));
vi.mock("@/lib/crm/schema", () => ({ ensureCrmTables: mocks.schema }));
vi.mock("@/lib/acting-user", () => ({ runAsUser: mocks.asUser }));
vi.mock("@/lib/crm/billing/refresh", () => ({
  refreshWaveInvoices: mocks.refresh,
}));
import { GET, dynamic, maxDuration } from "@/app/api/cron/wave-invoices/route";
const request = (header?: string) =>
  new Request("https://motion.test/api/cron/wave-invoices", {
    headers: header ? { authorization: header } : undefined,
  });
const nothing = { checked: 0, failed: 0, blocked: null };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "test-secret");
  mocks.schema.mockResolvedValue(undefined);
  mocks.query.mockResolvedValue({ rows: [] });
  mocks.asUser.mockImplementation(async (id, fn) => {
    mocks.principal = id;
    try {
      return await fn();
    } finally {
      mocks.principal = "";
    }
  });
  mocks.refresh.mockResolvedValue(nothing);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("Wave invoices cron", () => {
  it("is not configured without CRON_SECRET", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request())).status).toBe(503);
    expect(mocks.schema).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("refuses without the secret", async () => {
    for (const header of [undefined, "test-secret", "Bearer wrong"]) {
      expect((await GET(request(header))).status, `${header}`).toBe(401);
    }
    expect(mocks.schema).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("does nothing when no Wave customer is linked", async () => {
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      owners: { processed: 0, failed: 0, blocked: 0, remaining: 0 },
      customers: { checked: 0, failed: 0 },
    });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("refreshes each owner as that owner", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    mocks.query.mockResolvedValueOnce({
      rows: [{ user_id: "owner-a" }, { user_id: "owner-b" }],
    });
    const results: Record<string, unknown> = {
      "owner-a": { checked: 2, failed: 1, blocked: null },
      "owner-b": { checked: 0, failed: 0, blocked: "no_token" },
    };
    const seen: string[] = [];
    mocks.refresh.mockImplementation(async (options) => {
      seen.push(mocks.principal);
      expect(options.dealId).toBeUndefined();
      return results[mocks.principal];
    });
    const req = request("Bearer test-secret");
    const response = await GET(req);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      owners: { processed: 2, failed: 0, blocked: 1, remaining: 0 },
      customers: { checked: 2, failed: 1 },
    });
    expect(seen).toEqual(["owner-a", "owner-b"]);
    // One shared deadline, four minutes out, and the request's own signal.
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    for (const [options] of mocks.refresh.mock.calls) {
      expect(options.deadline).toBe(now + 240000);
      expect(options.signal).toBe(req.signal);
    }
    // Owners are every owner with a linked customer, whether or not Gmail sync is on.
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.query.mock.calls[0][0]).toMatch(
      /^SELECT DISTINCT user_id FROM crm_deal_wave_customers\b/,
    );
    expect(mocks.query.mock.calls[0][0]).not.toMatch(/sync_enabled/);
    expect(mocks.schema).toHaveBeenCalledTimes(1);
  });
  it("continues the next owner after one fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({
      rows: [{ user_id: "a" }, { user_id: "b" }],
    });
    mocks.refresh.mockRejectedValueOnce(new Error("database is down"));
    mocks.refresh.mockResolvedValueOnce({
      checked: 1,
      failed: 0,
      blocked: null,
    });
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      owners: { processed: 1, failed: 1, blocked: 0, remaining: 0 },
      customers: { checked: 1, failed: 0 },
    });
    expect(mocks.asUser).toHaveBeenCalledTimes(2);
  });
  it("logs a failed owner by id and kind of error, never by what the error says", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({
      rows: [
        { user_id: "owner-a" },
        { user_id: "owner-b" },
        { user_id: "owner-c" },
        { user_id: "owner-d" },
      ],
    });
    // Words an error might carry: the key, a request header, a customer name.
    const words = "Authorization: Bearer wave-key-123 for Crestmoor Learning Hub";
    class DatabaseDown extends Error {
      name = "DatabaseDown";
    }
    mocks.refresh.mockRejectedValueOnce(new DatabaseDown(words));
    mocks.refresh.mockResolvedValueOnce(nothing);
    mocks.refresh.mockRejectedValueOnce(words);
    mocks.refresh.mockRejectedValueOnce(null);

    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      owners: { processed: 1, failed: 3, blocked: 0, remaining: 0 },
      customers: { checked: 0, failed: 0 },
    });

    // One fixed line for each owner that failed, none for the one that didn't.
    expect(log.mock.calls).toEqual([
      ["[wave-invoices] Refresh failed for owner owner-a: DatabaseDown"],
      ["[wave-invoices] Refresh failed for owner owner-c: string"],
      ["[wave-invoices] Refresh failed for owner owner-d: object"],
    ]);
    const logged = JSON.stringify(log.mock.calls);
    for (const leaked of ["wave-key-123", "Bearer", "Crestmoor", "Authorization"])
      expect(logged, leaked).not.toContain(leaked);
    // The response says how many failed, and nothing more.
    expect(mocks.asUser).toHaveBeenCalledTimes(4);
  });
  it("starts no owner near the deadline", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    mocks.query.mockResolvedValueOnce({
      rows: [{ user_id: "a" }, { user_id: "b" }, { user_id: "c" }],
    });
    // The first owner takes until 15 s before the deadline.
    mocks.refresh.mockImplementationOnce(async (options) => {
      now = options.deadline - 15000;
      return nothing;
    });
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      owners: { processed: 1, failed: 0, blocked: 0, remaining: 2 },
      customers: { checked: 0, failed: 0 },
    });
    expect(mocks.asUser).toHaveBeenCalledTimes(1);
  });
  it("is configured like the CRM sync cron, and scheduled hourly at :17", () => {
    expect({ dynamic, maxDuration }).toEqual({
      dynamic: "force-dynamic",
      maxDuration: 300,
    });
    const { crons } = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../../../vercel.json", import.meta.url)),
        "utf8",
      ),
    ) as { crons: Array<{ path: string; schedule: string }> };
    expect(crons).toContainEqual({
      path: "/api/cron/wave-invoices",
      schedule: "17 * * * *",
    });
    // The new cron is added beside the others, not in place of one.
    expect(crons.map((cron) => cron.path)).toEqual(
      expect.arrayContaining(["/api/cron/crm-sync", "/api/cron/email-outbox"]),
    );
  });
});
