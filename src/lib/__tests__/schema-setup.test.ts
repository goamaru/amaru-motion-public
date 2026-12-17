import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const query = vi.fn();

vi.mock("@/lib/db", () => ({ query }));

async function loadSchemaSetup() {
  vi.resetModules();
  return import("@/lib/schema-setup");
}

/** Answer the catalog check the way Postgres would. */
function catalogSaysCurrent(current: boolean) {
  query.mockReset().mockResolvedValue([{ current }]);
}

const OUTBOX = {
  relations: ["email_outbox", "idx_email_outbox_created_at"],
  columns: { email_outbox: ["bcc"] },
};

let setup: Mock<() => Promise<void>>;

beforeEach(() => {
  setup = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
});

describe("schemaSetup", () => {
  /* Supabase reloads PostgREST's schema cache after every ALTER TABLE, even a
     no-op ADD COLUMN IF NOT EXISTS, so a current schema must cost one read. */
  it("skips the setup when the catalog shows the schema is current", async () => {
    catalogSaysCurrent(true);
    const { schemaSetup } = await loadSchemaSetup();

    await schemaSetup(OUTBOX, setup)();

    expect(setup).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("runs the setup when the catalog is missing an object", async () => {
    catalogSaysCurrent(false);
    const { schemaSetup } = await loadSchemaSetup();

    await schemaSetup(OUTBOX, setup)();

    expect(setup).toHaveBeenCalledTimes(1);
  });

  it("checks the catalog once per instance, even for concurrent first calls", async () => {
    catalogSaysCurrent(true);
    const { schemaSetup } = await loadSchemaSetup();
    const ensure = schemaSetup(OUTBOX, setup);

    await Promise.all([ensure(), ensure()]);
    await ensure();

    expect(query).toHaveBeenCalledTimes(1);
  });

  it("does not repeat a setup that succeeded", async () => {
    catalogSaysCurrent(false);
    const { schemaSetup } = await loadSchemaSetup();
    const ensure = schemaSetup(OUTBOX, setup);

    await ensure();
    await ensure();

    expect(setup).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("retries on the next call after the setup fails", async () => {
    catalogSaysCurrent(false);
    setup.mockRejectedValueOnce(new Error("lock timeout"));
    const { schemaSetup } = await loadSchemaSetup();
    const ensure = schemaSetup(OUTBOX, setup);

    await expect(ensure()).rejects.toThrow("lock timeout");
    await ensure();

    expect(setup).toHaveBeenCalledTimes(2);
  });

  it("retries on the next call after the catalog check fails", async () => {
    query
      .mockReset()
      .mockRejectedValueOnce(new Error("Connection terminated unexpectedly"))
      .mockResolvedValue([{ current: true }]);
    const { schemaSetup } = await loadSchemaSetup();
    const ensure = schemaSetup(OUTBOX, setup);

    await expect(ensure()).rejects.toThrow("Connection terminated unexpectedly");
    await ensure();

    expect(query).toHaveBeenCalledTimes(2);
    expect(setup).not.toHaveBeenCalled();
  });
});
