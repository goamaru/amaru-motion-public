import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  schema: vi.fn(),
  asUser: vi.fn(),
  sync: vi.fn(),
  jobs: vi.fn(),
  names: vi.fn(),
  asks: vi.fn(),
  principal: "",
}));
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query } }));
vi.mock("@/lib/crm/schema", () => ({ ensureCrmTables: mocks.schema }));
vi.mock("@/lib/acting-user", () => ({ runAsUser: mocks.asUser }));
vi.mock("@/lib/crm/sync/engine", () => ({ runCrmSync: mocks.sync }));
vi.mock("@/lib/crm/jobs", () => ({ processProactiveJobs: mocks.jobs }));
vi.mock("@/lib/crm/store/company-names", () => ({
  nameCompaniesFromWebsites: mocks.names,
  nameCompaniesByAsking: mocks.asks,
}));
import { GET } from "@/app/api/cron/crm-sync/route";
import { publicHtml } from "@/lib/crm/enrichment";
import { askCompanyName } from "@/lib/crm/ai/company-name";
const request = (header?: string) =>
  new Request("https://motion.test/api/cron/crm-sync", {
    headers: header ? { authorization: header } : undefined,
  });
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
  mocks.sync.mockResolvedValue({ errors: 0 });
  mocks.jobs.mockResolvedValue({ completed: 0 });
  mocks.names.mockResolvedValue({ checked: 0, named: 0, proposed: 0 });
  mocks.asks.mockResolvedValue({ asked: 0, named: 0, proposed: 0 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("CRM cron authorization and fairness", () => {
  it("refuses missing configuration without database or provider work", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request())).status).toBe(503);
    expect(mocks.schema).not.toHaveBeenCalled();
  });
  it.each([undefined, "test-secret", "Bearer wrong"])(
    "rejects invalid authorization %s",
    async (header) => {
      expect((await GET(request(header))).status).toBe(401);
      expect(mocks.query).not.toHaveBeenCalled();
    },
  );
  it("does no work for an empty enabled-user set", async () => {
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      processed: 0,
      failed: 0,
      remaining: 0,
    });
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it("runs each owner in its principal and gives each a bounded share of one deadline", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    mocks.query.mockResolvedValueOnce({
      rows: [{ user_id: "owner-a" }, { user_id: "owner-b" }],
    });
    const seen: string[] = [];
    mocks.sync.mockImplementation(async (options) => {
      seen.push(mocks.principal);
      expect(options.deadline).toBeLessThanOrEqual(now + 235000);
    });
    const response = await GET(request("Bearer test-secret"));
    expect(await response.json()).toEqual({
      processed: 2,
      failed: 0,
      remaining: 0,
    });
    expect(seen).toEqual(["owner-a", "owner-b"]);
    expect(mocks.sync.mock.calls[0][0].deadline).toBeLessThan(
      mocks.sync.mock.calls[1][0].deadline,
    );
    expect(mocks.query.mock.calls.slice(1).map((c) => c[1])).toEqual([
      ["owner-a"],
      ["owner-b"],
    ]);
  });
  it("continues the next owner after one fails", async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ user_id: "a" }, { user_id: "b" }],
    });
    mocks.sync.mockRejectedValueOnce(new Error("source unavailable"));
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      processed: 1,
      failed: 1,
      remaining: 0,
    });
    expect(mocks.asUser).toHaveBeenCalledTimes(2);
  });
  it("counts a run with a failed step as failed, and logs its codes and counts, nothing else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "a" }, { user_id: "b" }] });
    const counts = { queued: 2, filed: 2, sorted: 1, sort_errors: 0, source_errors: 0 };
    const run = (steps: Record<string, unknown>) => ({
      errors: 0,
      run: {
        started_at: "2026-10-26T19:00:00.000Z",
        finished_at: "2026-10-26T19:00:04.000Z",
        out_of_time: false,
        steps,
        counts,
      },
    });
    mocks.sync
      .mockResolvedValueOnce(
        run({ gmail: { status: "ok" }, calendar: { status: "failed", code: "403" } }),
      )
      .mockResolvedValueOnce(run({ gmail: { status: "ok" }, calendar: { status: "ok" } }));
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      processed: 1,
      failed: 1,
      remaining: 0,
    });
    expect(error).toHaveBeenCalledWith("[crm-sync] run had trouble", {
      steps: { gmail: "ok", calendar: "failed:403" },
      ...counts,
      out_of_time: false,
      ms: 4000,
    });
    expect(log).toHaveBeenCalledWith("[crm-sync] run", {
      steps: { gmail: "ok", calendar: "ok" },
      ...counts,
      out_of_time: false,
      ms: 4000,
    });
  });
  it("logs a waiting run as a warning, and an owner's thrown failure by its code alone", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "a" }, { user_id: "b" }] });
    mocks.sync
      .mockResolvedValueOnce({
        errors: 0,
        run: {
          started_at: "2026-10-26T19:00:00.000Z",
          finished_at: "2026-10-26T19:00:01.000Z",
          out_of_time: false,
          steps: { gmail: { status: "waiting", code: "GMAIL_QUOTA_EXCEEDED" } },
          counts: { queued: 0, filed: 0, sorted: 0, sort_errors: 0, source_errors: 0 },
        },
      })
      .mockRejectedValueOnce(
        Object.assign(new Error("connect failed for sam@example.org"), {
          code: "ECONNREFUSED",
        }),
      );
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      processed: 1,
      failed: 1,
      remaining: 0,
    });
    expect(warn.mock.calls[0][0]).toBe("[crm-sync] run");
    expect(error).toHaveBeenCalledWith("[crm-sync] run failed", {
      code: "ECONNREFUSED",
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("sam@example.org");
  });
  it("names companies from their websites last, in the owner's time left", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "owner-a" }] });
    const order: string[] = [];
    mocks.sync.mockImplementation(async () => void order.push("sync"));
    mocks.jobs.mockImplementation(async () => void order.push("jobs"));
    mocks.names.mockImplementation(async () => {
      order.push(`names:${mocks.principal}`);
      return { checked: 2, named: 1, proposed: 0 };
    });
    const req = request("Bearer test-secret");
    expect(await (await GET(req)).json()).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
    });
    expect(order).toEqual(["sync", "jobs", "names:owner-a"]);
    // The public-website reader, by the sync's own deadline.
    const [read, options] = mocks.names.mock.calls[0];
    expect(read).toBe(publicHtml);
    expect(options).toEqual({
      deadline: mocks.sync.mock.calls[0][0].deadline,
      signal: req.signal,
    });
    // Its counts, never a name or a domain.
    expect(log).toHaveBeenCalledWith("[crm-sync] company names", {
      checked: 2,
      named: 1,
      proposed: 0,
    });
  });
  it("leaves naming companies to a later run when sync used the owner's time", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "owner-a" }] });
    mocks.sync.mockImplementation(async (options) => {
      now = options.deadline - 5000;
    });
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
    });
    expect(mocks.names).not.toHaveBeenCalled();
    expect(mocks.asks).not.toHaveBeenCalled();
  });
  it("keeps a failure naming companies from failing the owner's sync, and logs its code alone", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "a" }] });
    mocks.names.mockRejectedValueOnce(
      Object.assign(new Error("lookup failed for goacme.example"), {
        code: "ENOTFOUND",
      }),
    );
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
    });
    expect(error).toHaveBeenCalledWith("[crm-sync] company names failed", {
      code: "ENOTFOUND",
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("goacme.example");
  });
  it("asks the AI about companies whose website gave no name, after the websites are read", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "owner-a" }] });
    const order: string[] = [];
    mocks.sync.mockImplementation(async () => void order.push("sync"));
    mocks.jobs.mockImplementation(async () => void order.push("jobs"));
    mocks.names.mockImplementation(async () => {
      order.push("names");
      return { checked: 0, named: 0, proposed: 0 };
    });
    mocks.asks.mockImplementation(async () => {
      order.push(`asks:${mocks.principal}`);
      return { asked: 3, named: 1, proposed: 1 };
    });
    const req = request("Bearer test-secret");
    expect(await (await GET(req)).json()).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
    });
    expect(order).toEqual(["sync", "jobs", "names", "asks:owner-a"]);
    // The CRM's own asker, by the sync's own deadline.
    const [ask, options] = mocks.asks.mock.calls[0];
    expect(ask).toBe(askCompanyName);
    expect(options).toEqual({
      deadline: mocks.sync.mock.calls[0][0].deadline,
      signal: req.signal,
    });
    // Its counts, never a name or a domain; nothing for the websites, which had none to read.
    expect(log).toHaveBeenCalledWith("[crm-sync] company names asked", {
      asked: 3,
      named: 1,
      proposed: 1,
    });
    expect(log).not.toHaveBeenCalledWith("[crm-sync] company names", expect.anything());
  });
  it("says nothing of a run that asked the AI about no company", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "owner-a" }] });
    await GET(request("Bearer test-secret"));
    expect(mocks.asks).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalledWith("[crm-sync] company names asked", expect.anything());
  });
  it("leaves asking the AI to a later run when reading websites used the owner's time", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "owner-a" }] });
    mocks.names.mockImplementation(async (_read, options) => {
      now = options.deadline - 5000;
      return { checked: 0, named: 0, proposed: 0 };
    });
    await GET(request("Bearer test-secret"));
    expect(mocks.names).toHaveBeenCalledTimes(1);
    expect(mocks.asks).not.toHaveBeenCalled();
  });
  it("keeps a failure asking the AI from failing the owner's sync, and logs its code alone", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "a" }] });
    mocks.asks.mockRejectedValueOnce(
      Object.assign(new Error("OpenAI request failed for nvb.example"), {
        code: "ETIMEDOUT",
      }),
    );
    expect(await (await GET(request("Bearer test-secret"))).json()).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
    });
    expect(error).toHaveBeenCalledWith("[crm-sync] company names asked failed", {
      code: "ETIMEDOUT",
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("nvb.example");
  });
  it("still asks the AI when reading websites failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.query.mockResolvedValueOnce({ rows: [{ user_id: "a" }] });
    mocks.names.mockRejectedValueOnce(new Error("lookup failed"));
    await GET(request("Bearer test-secret"));
    expect(mocks.asks).toHaveBeenCalledTimes(1);
  });
});
