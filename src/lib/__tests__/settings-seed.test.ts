import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, queryOne } = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/db", () => ({ query, queryOne }));

const SEED = "INSERT INTO settings (key, value, label, category, is_secret) VALUES";
const seedRuns = () => query.mock.calls.filter(([sql]) => String(sql).includes(SEED)).length;

/** A fresh instance: settings keeps whether it has seeded in module state. */
async function coldSettings() {
  vi.resetModules();
  return import("@/lib/settings");
}

beforeEach(() => {
  query.mockReset();
  queryOne.mockReset();
  query.mockResolvedValue([]);
  queryOne.mockResolvedValue(null);
});

describe("settings on a cold instance", () => {
  /* KITT's voice reads seven settings at once. Each one used to run the seed
     and its fix-ups again, all through a pool of two connections. */
  it("seeds once when several reads start together", async () => {
    const { getSetting } = await coldSettings();

    await Promise.all([
      getSetting("seed_test_a"),
      getSetting("seed_test_b"),
      getSetting("seed_test_c"),
    ]);

    expect(seedRuns()).toBe(1);
  });

  it("seeds again on the next read after a seed that failed", async () => {
    const { getSetting } = await coldSettings();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes(SEED) && seedRuns() === 1) throw new Error("connection timeout");
      return [];
    });

    await expect(getSetting("seed_test_a")).rejects.toThrow("connection timeout");
    await expect(getSetting("seed_test_a")).resolves.toBe("");

    expect(seedRuns()).toBe(2);
  });
});

describe("seeded settings rows", () => {
  it("seeds About you empty and the new writer off", async () => {
    const { getSetting } = await coldSettings();
    await getSetting("seed_test_a");

    const seedSql = String(query.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes(SEED)));
    for (const row of [
      "('about_you_text', '', 'About you (facts AI drafts may use)', 'email', FALSE)",
      "('about_you_links', '[]', 'Links you share (JSON)', 'email', FALSE)",
      "('draft_writer_enabled', 'false', 'New AI writer for replies (true | false)', 'email', FALSE)",
      "('draft_writer_effort', 'low', 'AI writer thinking (low | medium)', 'email', FALSE)",
    ]) {
      expect(seedSql).toContain(row);
    }
  });
});
