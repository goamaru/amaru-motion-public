import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { ZodError } from "zod";
import { pool } from "@/lib/db";
import { runAsUser } from "@/lib/acting-user";
import type { WaveInvoice } from "@/lib/wave/client";
import { ensureCrmTables } from "../schema";
import { CRM_ONGOING_DEALS_SQL } from "../billing-schema-sql";
import {
  createRecord,
  deleteRecords,
  editRecord,
  restoreRecords,
  getRecord,
  listRecords,
} from "../store/records";
import {
  addWork,
  applyWaveInvoices,
  dealBilling,
  dueWaveCustomers,
  editWork,
  markCopied,
  matchWork,
  recordWaveError,
  removeRate,
  removeWork,
  saveRate,
  setLeftOut,
  setWaveCustomers,
} from "../store/billing";
import { withCrmRead, withCrmTransaction } from "../store/transaction";
import type { Classification } from "../ai/sorter";
import { executeCrmTool } from "../kitt-tools";
import { applyClassification } from "../store/classification";
import {
  board,
  linkDealPerson,
  moveDeal,
  moveStageInTransaction,
} from "../store/deals";
import { ingestThreadMessages } from "../store/ingest";
import { claimSyncLease } from "../store/sync";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const asA = <T>(fn: () => Promise<T>) => runAsUser(A, fn);
const asB = <T>(fn: () => Promise<T>) => runAsUser(B, fn);
type Attempt = () => Promise<unknown>;

const BILLING_TABLES = [
  "crm_deal_rates",
  "crm_deal_wave_customers",
  "crm_deal_invoices",
  "crm_deal_work",
] as const;
type BillingTable = (typeof BILLING_TABLES)[number];

/** A valid row per billing table; a test overrides the field it is about. */
const validRow = (owner: string, deal: string) => ({
  crm_deal_rates: {
    user_id: owner,
    deal_id: deal,
    name: "Coaching",
    amount_cents: 15000,
    unit: "hour",
  },
  crm_deal_wave_customers: {
    user_id: owner,
    deal_id: deal,
    customer_id: "cust-1",
    customer_name: "Crestmoor Learning Hub",
  },
  crm_deal_invoices: {
    user_id: owner,
    deal_id: deal,
    wave_invoice_id: "inv-1",
    wave_customer_id: "cust-1",
    customer_name: "Crestmoor Learning Hub",
    invoice_number: "1023",
    invoice_date: "2026-08-14",
    status: "SENT",
    currency: "USD",
    total_cents: 60000,
    paid_cents: 0,
    due_cents: 60000,
  },
  crm_deal_work: {
    user_id: owner,
    deal_id: deal,
    worked_on: "2026-08-12",
    description: "Coaching, 1.5 hours",
    amount_cents: 22500,
    currency: "USD",
  },
});

function add(
  table: BillingTable,
  owner: string,
  deal: string,
  over: Record<string, unknown> = {},
) {
  const row: Record<string, unknown> = {
    ...validRow(owner, deal)[table],
    ...over,
  };
  const columns = Object.keys(row);
  return pool.query(
    `INSERT INTO ${table}(${columns.join(",")}) VALUES(${columns.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`,
    Object.values(row),
  );
}

async function seedDeal(
  owner: string,
  name = "MEDstudy",
  extra: Record<string, unknown> = {},
) {
  const company = await runAsUser(owner, () =>
    createRecord("companies", { name: `${name} Inc` }),
  );
  return runAsUser(owner, () =>
    createRecord("deals", { name, company_id: company.id, ...extra }),
  );
}

/** A deal turned ongoing by the same edit the form sends. */
async function seedOngoing(owner: string, name = "MEDstudy") {
  const deal = await seedDeal(owner, name);
  await runAsUser(owner, () =>
    editRecord("deals", deal.id, { pricing: "ongoing" }),
  );
  return deal;
}

// Rows are read straight from the tables, so the casts keep BIGINT readable as
// a number here. What the store functions return is asserted as it comes.
const dealRow = async (id: string) =>
  (
    await pool.query(
      "SELECT pricing, value_cents::int AS value_cents, currency FROM crm_deals WHERE id=$1",
      [id],
    )
  ).rows[0];
const ratesOf = async (deal: string) =>
  (
    await pool.query(
      "SELECT name, amount_cents::int AS amount_cents, unit FROM crm_deal_rates WHERE deal_id=$1 ORDER BY created_at, id",
      [deal],
    )
  ).rows;
const workOf = async (deal: string) =>
  (
    await pool.query(
      `SELECT description, amount_cents::int AS amount_cents, rate_name, quantity,
         invoice_id IS NOT NULL AS on_invoice, copied_at IS NOT NULL AS copied
       FROM crm_deal_work WHERE deal_id=$1 ORDER BY description`,
      [deal],
    )
  ).rows;

/** An invoice as the Wave client returns it. A test overrides its own fields. */
const waveInvoice = (over: Partial<WaveInvoice> = {}): WaveInvoice => ({
  id: "inv-1",
  invoiceNumber: "1023",
  invoiceDate: "2026-08-14",
  dueDate: "2026-09-13",
  status: "SENT",
  currency: "USD",
  totalCents: 60000,
  paidCents: 0,
  dueCents: 60000,
  viewUrl: "https://next.waveapps.com/invoices/inv-1",
  modifiedAt: "2026-08-14T15:00:00.000Z",
  customer: { id: "cust-1", name: "Crestmoor Learning Hub" },
  lines: [
    { description: "Coaching, 4 hours", quantity: "4", totalCents: 60000 },
  ],
  ...over,
});
const billedTo = (id: string, name: string, over: Partial<WaveInvoice> = {}) =>
  waveInvoice({ customer: { id, name }, ...over });
const link = (deal: string, ...customers: Array<[id: string, name: string]>) =>
  asA(() =>
    setWaveCustomers(deal, {
      customers: customers.map(([id, name]) => ({ id, name })),
    }),
  );
const sync = (
  customer: string,
  invoices: WaveInvoice[],
  mode: "changes" | "full" = "full",
) => asA(() => applyWaveInvoices(customer, invoices, mode));
const addLine = (deal: string, description: string, amount_cents = 15000) =>
  asA(() =>
    addWork(deal, { worked_on: "2026-08-12", description, amount_cents }),
  );
const invoiceIdOf = async (waveId: string): Promise<string> =>
  (
    await pool.query(
      "SELECT id FROM crm_deal_invoices WHERE wave_invoice_id=$1",
      [waveId],
    )
  ).rows[0].id;
const rowIds = async (deal: string) =>
  (
    await pool.query(
      "SELECT id FROM crm_deal_invoices WHERE deal_id=$1 ORDER BY wave_invoice_id",
      [deal],
    )
  ).rows.map((row) => row.id);
const invoicesOf = async (deal: string) =>
  (
    await pool.query(
      `SELECT wave_invoice_id, wave_customer_id, customer_name, status,
         total_cents::int AS total_cents, left_out, removed_at IS NOT NULL AS removed
       FROM crm_deal_invoices WHERE deal_id=$1 ORDER BY wave_invoice_id`,
      [deal],
    )
  ).rows;
const linksOf = async (deal: string) =>
  (
    await pool.query(
      "SELECT customer_id, customer_name FROM crm_deal_wave_customers WHERE deal_id=$1 ORDER BY customer_id",
      [deal],
    )
  ).rows;
/** Each work line of the deal, with whether an invoice covers it. */
const matchedLines = async (deal: string) =>
  (await workOf(deal)).map((w) => [w.description, w.on_invoice]);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

// Where an import or the sync leaves a deal. A hand move would also stop the AI
// moving it for a week, which would hide what these tests are about.
const putIn = (deal: string, stage: string) =>
  pool.query("UPDATE crm_deals SET stage=$2 WHERE id=$1", [deal, stage]);
const stageOf = async (deal: string): Promise<string> =>
  (await pool.query("SELECT stage FROM crm_deals WHERE id=$1", [deal])).rows[0]
    .stage;
const stageEvents = async () =>
  (
    await pool.query(
      "SELECT from_stage, to_stage, changed_by FROM crm_deal_stage_events ORDER BY created_at, id",
    )
  ).rows;
const revisionOf = async (deal: string): Promise<number> =>
  (await pool.query("SELECT revision FROM crm_deals WHERE id=$1", [deal]))
    .rows[0].revision;

const CRESTMOOR = "smith@crestmoor.edu";
async function seedPerson(
  owner: string,
  name: string,
  address: string,
  company?: string,
) {
  return runAsUser(owner, () =>
    createRecord("people", {
      name,
      identities: [{ kind: "email", value: address }],
      company_id: company,
    }),
  );
}
/** A new email thread from this address, filed the way the sync files one. */
const arrives = (from: string, thread: string) =>
  asA(() =>
    withCrmTransaction((c, u) =>
      ingestThreadMessages(
        c,
        u,
        null,
        [
          {
            id: `${thread}-1`,
            threadId: thread,
            version: "v1",
            labels: ["INBOX"],
            sentAt: "2026-10-01T14:00:00.000Z",
            text: "Can we plan next term?",
            headers: {
              from,
              to: "arturo@goamaru.com",
              cc: "",
              subject: "Next term",
            },
          },
        ],
        ["arturo@goamaru.com"],
      ),
    ),
  );
/** The deal a thread is linked to, and how it came to be. */
const threadDeal = async (thread: string) =>
  (
    await pool.query(
      "SELECT deal_id, deal_link_source FROM crm_conversations WHERE external_id=$1",
      [thread],
    )
  ).rows[0];
const NOT_LINKED = { deal_id: null, deal_link_source: null };

let aiMoves = 0;
/** The sorter's high-confidence stage change, arriving from a thread. */
async function aiMove(
  deal: string,
  to: string,
  at = "2026-10-10T12:00:00.000Z",
) {
  const conversationId: string = (
    await pool.query(
      "INSERT INTO crm_conversations(user_id,channel,external_id,subject) VALUES($1,'email',$2,'Pricing') RETURNING id",
      [A, `ai-move-${++aiMoves}`],
    )
  ).rows[0].id;
  return asA(() =>
    withCrmTransaction((c, u) =>
      moveStageInTransaction(c, u, deal, to, null, {
        sourceKey: `${conversationId}:v1`,
        conversationId,
        at,
        reason: "They asked for pricing",
      }),
    ),
  );
}

/** One row in each billing table for the owner, work matched to the invoice. */
async function seedBilling(owner: string) {
  const deal = await seedDeal(owner);
  await add("crm_deal_rates", owner, deal.id);
  await add("crm_deal_wave_customers", owner, deal.id);
  const invoice = (await add("crm_deal_invoices", owner, deal.id)).rows[0];
  await add("crm_deal_work", owner, deal.id, { invoice_id: invoice.id });
}

/** What the Supabase Data API roles can still do with the billing tables. */
async function dataApiPrivileges() {
  return (
    await pool.query(
      `SELECT t AS "table", r AS role, p AS privilege
       FROM unnest($1::text[]) t, unnest('{anon,authenticated}'::text[]) r,
         unnest('{SELECT,INSERT,UPDATE,DELETE}'::text[]) p
       WHERE has_table_privilege(r, 'public.' || t, p)`,
      [BILLING_TABLES],
    )
  ).rows;
}

async function rowSecurity() {
  return (
    await pool.query(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
         (SELECT count(*)::int FROM pg_policies p
          WHERE p.schemaname='public' AND p.tablename=c.relname AND p.policyname='crm_owner') AS owner_policies
       FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname = ANY($1)
       ORDER BY c.relname`,
      [BILLING_TABLES],
    )
  ).rows;
}

// This suite runs only via the disposable-cluster script, in a database of its
// own: store.postgres.test.ts creates public.users too. Never use a shared DB.
describe.skipIf(!process.env.CRM_TEST_DATABASE_URL)(
  "CRM ongoing-deal tables against disposable Postgres",
  () => {
    beforeAll(async () => {
      const target = new URL(process.env.CRM_TEST_DATABASE_URL!);
      const socket = target.searchParams.get("host");
      if (
        process.env.DATABASE_URL !== target.toString() ||
        target.username !== "crm_test" ||
        !socket?.includes("motion-crm-pg-")
      )
        throw new Error("Refusing non-disposable CRM database.");
      await pool.query(
        "CREATE TABLE public.users (id UUID PRIMARY KEY,name TEXT,email TEXT)",
      );
      // Roles belong to the cluster, where the store suite may have made them.
      await pool.query(`DO $$ DECLARE r TEXT; BEGIN
        FOREACH r IN ARRAY ARRAY['anon','authenticated','crm_test_reader'] LOOP
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I', r); END IF;
        END LOOP;
      END $$`);
      // Simulate Supabase default grants, which the migration must remove.
      await pool.query(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated",
      );
      await pool.query("INSERT INTO public.users(id) VALUES ($1), ($2)", [
        A,
        B,
      ]);
      await ensureCrmTables();
    });
    beforeEach(async () => {
      const tables = (
        await pool.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'crm_%'",
        )
      ).rows;
      await pool.query(
        `TRUNCATE ${tables.map((t) => `public.${t.tablename}`).join(",")} CASCADE`,
      );
    });
    afterAll(async () => {
      await pool.end();
    });

    it("executes the checked-in ongoing-deals migration", async () => {
      expect(CRM_ONGOING_DEALS_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261017150000_crm_ongoing_deals.sql",
          "utf8",
        ),
      );
      // Replay on existing tables is safe and adds no second owner policy.
      await pool.query(CRM_ONGOING_DEALS_SQL);
      expect((await rowSecurity()).map((t) => t.owner_policies)).toEqual([
        1, 1, 1, 1,
      ]);
    });

    it("adds pricing with a fixed default", async () => {
      const deal = await seedDeal(A);
      expect(deal).toMatchObject({ pricing: "fixed" });
      expect(await asA(() => getRecord("deals", deal.id))).toMatchObject({
        pricing: "fixed",
      });
    });

    it("refuses one Wave customer on two deals", async () => {
      const dealOne = await seedDeal(A, "MEDstudy");
      const dealTwo = await seedDeal(A, "Crestmoor Learning Hub");
      await add("crm_deal_wave_customers", A, dealOne.id, {
        customer_id: "cust-1",
      });
      await expect(
        add("crm_deal_wave_customers", A, dealTwo.id, {
          customer_id: "cust-1",
        }),
      ).rejects.toMatchObject({ code: "23505" });
      // The rule is one deal per customer, and only within one owner's CRM.
      await add("crm_deal_wave_customers", A, dealOne.id, {
        customer_id: "cust-2",
      });
      await add("crm_deal_wave_customers", B, (await seedDeal(B)).id, {
        customer_id: "cust-1",
      });
    });

    it("scopes every billing table to its owner", async () => {
      await seedBilling(A);
      // The test login is a superuser and skips RLS, so read as a plain role.
      await pool.query(
        `GRANT SELECT, UPDATE ON ${BILLING_TABLES.join(",")} TO crm_test_reader`,
      );
      const read = (table: BillingTable) =>
        withCrmRead(async (c) => {
          await c.query("SET LOCAL ROLE crm_test_reader");
          return (await c.query(`SELECT * FROM ${table}`)).rows;
        });
      for (const table of BILLING_TABLES) {
        expect(await asB(() => read(table)), table).toEqual([]);
        expect(
          (await asA(() => read(table))).map((row) => row.user_id),
          table,
        ).toEqual([A]);
        // Owner A cannot hand a row to owner B either.
        await expect(
          asA(() =>
            withCrmTransaction(async (c) => {
              await c.query("SET LOCAL ROLE crm_test_reader");
              await c.query(`UPDATE ${table} SET user_id=$1`, [B]);
            }),
          ),
          table,
        ).rejects.toMatchObject({
          code: "42501",
          message: expect.stringContaining("row-level security"),
        });
      }
      expect(await rowSecurity()).toEqual(
        [...BILLING_TABLES].sort().map((relname) => ({
          relname,
          relrowsecurity: true,
          relforcerowsecurity: true,
          owner_policies: 1,
        })),
      );
      expect(await dataApiPrivileges()).toEqual([]);
    });

    it("keeps billing rows on their own owner's deals and invoices", async () => {
      const mine = (await seedDeal(A)).id;
      const theirs = (await seedDeal(B)).id;
      const theirInvoice = (await add("crm_deal_invoices", B, theirs)).rows[0];
      for (const table of BILLING_TABLES) {
        await expect(add(table, A, theirs), table).rejects.toMatchObject({
          code: "23503",
        });
        await add(table, A, mine); // the same row on A's own deal is fine
      }
      const myInvoice = (
        await pool.query("SELECT id FROM crm_deal_invoices WHERE user_id=$1", [
          A,
        ])
      ).rows[0];
      await expect(
        add("crm_deal_work", A, mine, { invoice_id: theirInvoice.id }),
      ).rejects.toMatchObject({ code: "23503" });
      await add("crm_deal_work", A, mine, { invoice_id: myInvoice.id });
    });

    it("stores each Wave invoice once per owner", async () => {
      const dealOne = await seedDeal(A, "MEDstudy");
      const dealTwo = await seedDeal(A, "Crestmoor Learning Hub");
      await add("crm_deal_invoices", A, dealOne.id, {
        wave_invoice_id: "inv-1",
      });
      // Neither a re-sync nor a second deal can count the invoice again.
      await expect(
        add("crm_deal_invoices", A, dealOne.id, { wave_invoice_id: "inv-1" }),
      ).rejects.toMatchObject({ code: "23505" });
      await expect(
        add("crm_deal_invoices", A, dealTwo.id, { wave_invoice_id: "inv-1" }),
      ).rejects.toMatchObject({ code: "23505" });
      await add("crm_deal_invoices", B, (await seedDeal(B)).id, {
        wave_invoice_id: "inv-1",
      });
    });

    it("enforces the billing value rules", async () => {
      const deal = (await seedDeal(A)).id;
      const text = (length: number) => "x".repeat(length);
      const refused: Array<[BillingTable, Record<string, unknown>]> = [
        ["crm_deal_rates", { unit: "week" }],
        ["crm_deal_rates", { amount_cents: -1 }],
        ["crm_deal_rates", { name: "   " }],
        ["crm_deal_rates", { name: text(81) }],
        ["crm_deal_wave_customers", { last_error: "timeout" }],
        ["crm_deal_invoices", { currency: "US" }],
        ["crm_deal_work", { description: "" }],
        ["crm_deal_work", { description: text(501) }],
        ["crm_deal_work", { amount_cents: -1 }],
        ["crm_deal_work", { currency: "USDX" }],
      ];
      for (const [table, over] of refused)
        await expect(
          add(table, A, deal, over),
          `${table} ${JSON.stringify(over)}`,
        ).rejects.toMatchObject({ code: "23514" });
      await expect(
        add("crm_deal_rates", A, deal, { name: null }),
      ).rejects.toMatchObject({ code: "23502" });
      await expect(
        pool.query("UPDATE crm_deals SET pricing='monthly' WHERE id=$1", [
          deal,
        ]),
      ).rejects.toMatchObject({ code: "23514" });

      await pool.query("UPDATE crm_deals SET pricing='ongoing' WHERE id=$1", [
        deal,
      ]);
      for (const unit of ["hour", "session", "client", "flat"])
        await add("crm_deal_rates", A, deal, { name: text(80), unit });
      await add("crm_deal_rates", A, deal, { amount_cents: 0 });
      await add("crm_deal_work", A, deal, {
        description: text(500),
        amount_cents: 0,
      });
      for (const last_error of ["rejected", "unavailable", "not_found", null])
        await add("crm_deal_wave_customers", A, deal, {
          customer_id: `cust-${last_error}`,
          last_error,
        });
      // An overpaid invoice owes less than nothing; the amount may go negative.
      await add("crm_deal_invoices", A, deal, {
        status: "OVERPAID",
        paid_cents: 65000,
        due_cents: -5000,
      });
    });

    it("brings a database from before ongoing deals up to date on the next cold start", async () => {
      const deal = await seedDeal(A);
      // Production today: every earlier CRM migration applied, this one not.
      await pool.query(`DROP TABLE crm_deal_work, crm_deal_invoices, crm_deal_wave_customers, crm_deal_rates;
        ALTER TABLE crm_deals DROP COLUMN pricing`);

      vi.resetModules();
      const instance = await import("@/lib/db");
      try {
        await (await import("../schema")).ensureCrmTables();
      } finally {
        await instance.pool.end();
      }

      expect(
        (
          await pool.query("SELECT pricing FROM crm_deals WHERE id=$1", [
            deal.id,
          ])
        ).rows,
      ).toEqual([{ pricing: "fixed" }]);
      for (const table of BILLING_TABLES)
        expect(
          (await pool.query(`SELECT 1 FROM ${table}`)).rowCount,
          table,
        ).toBe(0);
      expect((await rowSecurity()).map((t) => t.owner_policies)).toEqual([
        1, 1, 1, 1,
      ]);
      expect(await dataApiPrivileges()).toEqual([]);
    });

    it("switching a deal to ongoing turns its value into a first rate", async () => {
      const deal = await seedDeal(A, "MEDstudy", { value_cents: 15000 });
      const switched = await asA(() =>
        editRecord("deals", deal.id, { pricing: "ongoing" }),
      );
      expect(switched).toMatchObject({ pricing: "ongoing", value_cents: null });
      expect(await ratesOf(deal.id)).toEqual([
        { name: "Rate", amount_cents: 15000, unit: "flat" },
      ]);
      expect(await dealRow(deal.id)).toMatchObject({
        pricing: "ongoing",
        value_cents: null,
      });
      // The value was cleared on purpose, so an import must not put one back.
      expect(
        (
          await pool.query("SELECT locked_fields FROM crm_deals WHERE id=$1", [
            deal.id,
          ])
        ).rows[0].locked_fields,
      ).toEqual(expect.arrayContaining(["pricing", "value_cents"]));
    });

    it("keeps the switch and the first rate together", async () => {
      const deal = await seedDeal(A, "MEDstudy", { value_cents: 15000 });
      // A database rule that refuses every rate, to fail the second half of the switch.
      await pool.query(`
        CREATE FUNCTION test_refuse_rate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rate refused'; END $$;
        CREATE TRIGGER test_refuse_rate BEFORE INSERT ON crm_deal_rates FOR EACH ROW EXECUTE FUNCTION test_refuse_rate()`);
      try {
        await expect(
          asA(() => editRecord("deals", deal.id, { pricing: "ongoing" })),
        ).rejects.toThrow("rate refused");
      } finally {
        await pool.query(
          "DROP TRIGGER test_refuse_rate ON crm_deal_rates; DROP FUNCTION test_refuse_rate()",
        );
      }
      // Neither half stuck: still a fixed deal with its value, and no rate.
      expect(await dealRow(deal.id)).toMatchObject({
        pricing: "fixed",
        value_cents: 15000,
      });
      expect(await ratesOf(deal.id)).toEqual([]);
    });

    it("makes a first rate only when a fixed deal with a value turns ongoing, and only once", async () => {
      // No value, so nothing to turn into a rate.
      const empty = await seedDeal(A, "No value");
      await asA(() => editRecord("deals", empty.id, { pricing: "ongoing" }));
      expect(await ratesOf(empty.id)).toEqual([]);

      const priced = await seedDeal(A, "Priced", { value_cents: 15000 });
      await asA(() => editRecord("deals", priced.id, { pricing: "ongoing" }));
      // Saved again as the form does on every edit: nothing new is made.
      await asA(() =>
        editRecord("deals", priced.id, {
          pricing: "ongoing",
          value_cents: null,
          notes: "Edited",
        }),
      );
      expect(await ratesOf(priced.id)).toHaveLength(1);
      // Back to one amount waits while the rate would be hidden, and then no
      // value comes back by itself.
      await expect(
        asA(() => editRecord("deals", priced.id, { pricing: "fixed" })),
      ).rejects.toMatchObject({ status: 409 });
      expect(await ratesOf(priced.id)).toHaveLength(1);
      const [rate] = (
        await pool.query("SELECT id FROM crm_deal_rates WHERE deal_id=$1", [
          priced.id,
        ])
      ).rows;
      await asA(() => removeRate(rate.id));
      await asA(() => editRecord("deals", priced.id, { pricing: "fixed" }));
      expect(await dealRow(priced.id)).toMatchObject({
        pricing: "fixed",
        value_cents: null,
      });
    });

    it("turns the value sent with the switch into the rate, else the saved one", async () => {
      // The form clears its hidden Value as it switches; the saved value still counts.
      const cleared = await seedDeal(A, "Cleared", { value_cents: 15000 });
      await asA(() =>
        editRecord("deals", cleared.id, {
          pricing: "ongoing",
          value_cents: null,
        }),
      );
      expect(await ratesOf(cleared.id)).toEqual([
        { name: "Rate", amount_cents: 15000, unit: "flat" },
      ]);
      // A value sent with the switch is the newer one.
      const changed = await seedDeal(A, "Changed", { value_cents: 15000 });
      await asA(() =>
        editRecord("deals", changed.id, {
          pricing: "ongoing",
          value_cents: 20000,
        }),
      );
      expect(await ratesOf(changed.id)).toEqual([
        { name: "Rate", amount_cents: 20000, unit: "flat" },
      ]);
      expect(await dealRow(changed.id)).toMatchObject({ value_cents: null });
    });

    it("creates an ongoing deal without a value", async () => {
      const company = await asA(() =>
        createRecord("companies", { name: "Crestmoor" }),
      );
      const create = (name: string, over: Record<string, unknown>) =>
        asA(() =>
          createRecord("deals", { name, company_id: company.id, ...over }),
        );
      // A value given at creation becomes the first rate, as in a switch.
      const withValue = await create("With value", {
        pricing: "ongoing",
        value_cents: 80000,
      });
      expect(withValue).toMatchObject({
        pricing: "ongoing",
        value_cents: null,
      });
      expect(await ratesOf(withValue.id)).toEqual([
        { name: "Rate", amount_cents: 80000, unit: "flat" },
      ]);
      const noValue = await create("No value", {
        pricing: "ongoing",
        value_cents: null,
      });
      expect(noValue).toMatchObject({ pricing: "ongoing", value_cents: null });
      expect(await ratesOf(noValue.id)).toEqual([]);
      // Saying nothing about pricing leaves a fixed deal with its value.
      const plain = await create("Plain", { value_cents: 5000 });
      expect(await dealRow(plain.id)).toMatchObject({
        pricing: "fixed",
        value_cents: 5000,
      });
      expect(await ratesOf(plain.id)).toEqual([]);
    });

    it("locks the value of a deal created ongoing, as a switch does, so an import can't write one", async () => {
      const company = await asA(() =>
        createRecord("companies", { name: "Crestmoor" }),
      );
      const create = (name: string, over: Record<string, unknown>) =>
        asA(() =>
          createRecord("deals", { name, company_id: company.id, ...over }),
        );
      const locked = async (id: string) =>
        (
          await pool.query("SELECT locked_fields FROM crm_deals WHERE id=$1", [
            id,
          ])
        ).rows[0].locked_fields;
      // With a value (which becomes the first rate) and without one.
      for (const over of [{ value_cents: 80000 }, {}])
        expect(
          await locked(
            (await create("Ongoing", { pricing: "ongoing", ...over })).id,
          ),
          JSON.stringify(over),
        ).toEqual(["value_cents"]);
      // A one-amount deal keeps its value open to an import, as before.
      expect(
        await locked(
          (await create("One amount", { value_cents: 5000 })).id,
        ),
      ).toEqual([]);
      expect(
        await locked(
          (await create("Fixed by name", { pricing: "fixed" })).id,
        ),
      ).toEqual([]);
    });

    it("won't give an ongoing deal a fixed value", async () => {
      const deal = await seedOngoing(A);
      await expect(
        asA(() => editRecord("deals", deal.id, { value_cents: 20000 })),
      ).rejects.toMatchObject({
        status: 409,
        message: "An ongoing deal has no fixed value. Add a rate instead.",
      });
      // No value is what the form sends for an ongoing deal, so that saves.
      await asA(() =>
        editRecord("deals", deal.id, {
          pricing: "ongoing",
          value_cents: null,
          notes: "Edited",
        }),
      );
      expect(await dealRow(deal.id)).toMatchObject({
        pricing: "ongoing",
        value_cents: null,
      });
    });

    it("refuses a currency change once billing exists", async () => {
      // Any one kind of billing row is enough to hold the currency.
      for (const table of [
        "crm_deal_rates",
        "crm_deal_work",
        "crm_deal_invoices",
      ] as const) {
        const deal = await seedDeal(A, `Billed ${table}`);
        await add(table, A, deal.id);
        await expect(
          asA(() =>
            editRecord("deals", deal.id, {
              currency: "EUR",
              notes: "Should not stick",
            }),
          ),
          table,
        ).rejects.toMatchObject({
          status: 409,
          message:
            "This deal already has billing in USD. Its currency can't change.",
        });
        // The refused edit changed nothing, not even its other fields.
        expect(await asA(() => getRecord("deals", deal.id))).toMatchObject({
          currency: "USD",
          notes: "",
        });
        // The form sends the currency on every save; the same one is no change.
        await asA(() =>
          editRecord("deals", deal.id, { currency: "USD", notes: "Saved" }),
        );
        expect(await dealRow(deal.id)).toMatchObject({ currency: "USD" });
      }
      // With no billing yet, the currency is free to change.
      const free = await seedDeal(A, "No billing");
      await asA(() => editRecord("deals", free.id, { currency: "EUR" }));
      expect(await dealRow(free.id)).toMatchObject({ currency: "EUR" });
    });

    it("a changed rate leaves existing work alone", async () => {
      const deal = await seedOngoing(A);
      const rate = await asA(() =>
        saveRate(deal.id, {
          name: "Coaching",
          amount_cents: 15000,
          unit: "hour",
        }),
      );
      const work = await asA(() =>
        addWork(deal.id, {
          worked_on: "2026-10-14",
          description: "Coaching, J. Smith, 1.5 hours",
          amount_cents: 15000,
          rate_name: "Coaching",
          quantity: 1.5,
        }),
      );
      const changed = await asA(() =>
        saveRate(deal.id, {
          id: rate.id,
          name: "Coaching",
          amount_cents: 17500,
          unit: "hour",
        }),
      );
      expect(changed).toMatchObject({ id: rate.id, amount_cents: 17500 });
      expect(await ratesOf(deal.id)).toEqual([
        { name: "Coaching", amount_cents: 17500, unit: "hour" },
      ]);
      expect(await workOf(deal.id)).toEqual([
        {
          description: "Coaching, J. Smith, 1.5 hours",
          amount_cents: 15000,
          rate_name: "Coaching",
          quantity: "1.50",
          on_invoice: false,
          copied: false,
        },
      ]);
      expect(work.amount_cents).toBe(15000);
    });

    it("adds, changes and removes rates and open work", async () => {
      const deal = await seedOngoing(A);
      const rate = await asA(() =>
        saveRate(deal.id, {
          name: "  Coaching ",
          amount_cents: 15000,
          unit: "hour",
        }),
      );
      // Money comes back as numbers, not the strings Postgres gives for BIGINT.
      expect(rate).toEqual({
        id: expect.any(String),
        deal_id: deal.id,
        name: "Coaching",
        amount_cents: 15000,
        unit: "hour",
      });
      const renamed = await asA(() =>
        saveRate(deal.id, {
          id: rate.id,
          name: "Workshop",
          amount_cents: 80000,
          unit: "flat",
        }),
      );
      expect(renamed).toEqual({
        ...rate,
        name: "Workshop",
        amount_cents: 80000,
        unit: "flat",
      });
      // A rate is changed through its own deal only.
      const other = await seedOngoing(A, "Crestmoor Learning Hub");
      await expect(
        asA(() =>
          saveRate(other.id, {
            id: rate.id,
            name: "Moved",
            amount_cents: 1,
            unit: "flat",
          }),
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(await ratesOf(deal.id)).toEqual([
        { name: "Workshop", amount_cents: 80000, unit: "flat" },
      ]);

      const work = await asA(() =>
        addWork(deal.id, {
          worked_on: "2026-10-14",
          description: "Coaching, J. Smith",
          amount_cents: 22500,
          rate_name: "Coaching",
          quantity: "1.5",
        }),
      );
      expect(work).toEqual({
        id: expect.any(String),
        deal_id: deal.id,
        worked_on: "2026-10-14",
        description: "Coaching, J. Smith",
        amount_cents: 22500,
        currency: "USD",
        rate_name: "Coaching",
        quantity: "1.50",
        invoice_id: null,
        copied_at: null,
      });
      // Its amount is its own: editing it by hand, and dropping the quick fill.
      const edited = await asA(() =>
        editWork(work.id, {
          amount_cents: 30000,
          rate_name: null,
          quantity: null,
        }),
      );
      expect(edited).toEqual({
        ...work,
        amount_cents: 30000,
        rate_name: null,
        quantity: null,
      });
      await expect(asA(() => editWork(work.id, {}))).rejects.toMatchObject({
        status: 400,
        message: "Choose a field to change.",
      });

      await asA(() => removeWork(work.id));
      await asA(() => removeRate(rate.id));
      expect(await workOf(deal.id)).toEqual([]);
      expect(await ratesOf(deal.id)).toEqual([]);
      const gone: Attempt[] = [
        () => removeWork(work.id),
        () => removeRate(rate.id),
        () => editWork(work.id, { amount_cents: 1 }),
      ];
      for (const attempt of gone)
        await expect(asA(attempt)).rejects.toMatchObject({ status: 404 });
    });

    it("records work in the deal's currency", async () => {
      const deal = await seedDeal(A, "Euro partner", { currency: "EUR" });
      await asA(() => editRecord("deals", deal.id, { pricing: "ongoing" }));
      const work = await asA(() =>
        addWork(deal.id, {
          worked_on: "2026-10-14",
          description: "Workshop",
          amount_cents: 80000,
        }),
      );
      expect(work.currency).toBe("EUR");
    });

    it("refuses billing on a fixed deal", async () => {
      const deal = await seedDeal(A);
      const rate = (await add("crm_deal_rates", A, deal.id)).rows[0];
      const work = (await add("crm_deal_work", A, deal.id)).rows[0];
      const newRate = { name: "Workshop", amount_cents: 80000, unit: "flat" };
      const newWork = {
        worked_on: "2026-10-14",
        description: "Workshop",
        amount_cents: 80000,
      };
      const attempts: Attempt[] = [
        () => saveRate(deal.id, newRate),
        () => saveRate(deal.id, { ...newRate, id: rate.id }),
        () => removeRate(rate.id),
        () => addWork(deal.id, newWork),
        () => editWork(work.id, { amount_cents: 1 }),
        () => removeWork(work.id),
        () => markCopied(deal.id, [work.id]),
      ];
      for (const attempt of attempts)
        await expect(asA(attempt)).rejects.toMatchObject({
          status: 409,
          message: "Make this deal ongoing first.",
        });
      // Nothing was written, changed or removed.
      expect(await ratesOf(deal.id)).toEqual([
        { name: "Coaching", amount_cents: 15000, unit: "hour" },
      ]);
      expect(await workOf(deal.id)).toEqual([
        {
          description: "Coaching, 1.5 hours",
          amount_cents: 22500,
          rate_name: null,
          quantity: null,
          on_invoice: false,
          copied: false,
        },
      ]);
    });

    it("refuses to edit work that's on an invoice", async () => {
      const deal = await seedOngoing(A);
      const invoice = (
        await add("crm_deal_invoices", A, deal.id, { invoice_number: "1023" })
      ).rows[0];
      const work = (
        await add("crm_deal_work", A, deal.id, { invoice_id: invoice.id })
      ).rows[0];
      const refusal = {
        status: 409,
        message:
          "This work is already on invoice #1023. Untick it there first.",
      };
      await expect(
        asA(() => editWork(work.id, { amount_cents: 1 })),
      ).rejects.toMatchObject(refusal);
      await expect(asA(() => removeWork(work.id))).rejects.toMatchObject(
        refusal,
      );
      expect(await workOf(deal.id)).toEqual([
        expect.objectContaining({ amount_cents: 22500, on_invoice: true }),
      ]);
      // Unticked on the invoice, the line is open again.
      await pool.query("UPDATE crm_deal_work SET invoice_id=NULL WHERE id=$1", [
        work.id,
      ]);
      await asA(() => editWork(work.id, { amount_cents: 20000 }));
      await asA(() => removeWork(work.id));
      expect(await workOf(deal.id)).toEqual([]);
    });

    it("marks only the copied lines", async () => {
      const deal = await seedOngoing(A);
      const other = await seedOngoing(A, "Crestmoor Learning Hub");
      const invoice = (await add("crm_deal_invoices", A, deal.id)).rows[0];
      const open = async (description: string) =>
        (
          await asA(() =>
            addWork(deal.id, {
              worked_on: "2026-10-14",
              description,
              amount_cents: 15000,
            }),
          )
        ).id;
      const [a, b, c] = [await open("A"), await open("B"), await open("C")];
      const onInvoice = (
        await add("crm_deal_work", A, deal.id, {
          description: "D",
          invoice_id: invoice.id,
        })
      ).rows[0].id;
      const elsewhere = (
        await add("crm_deal_work", A, other.id, { description: "E" })
      ).rows[0].id;
      const copied = async () =>
        (
          await pool.query(
            "SELECT description FROM crm_deal_work WHERE copied_at IS NOT NULL ORDER BY description",
          )
        ).rows.map((row) => row.description);

      // Only the deal's open lines are marked: not C (left out), D (already on
      // an invoice) or E (another deal's).
      expect(
        await asA(() => markCopied(deal.id, [a, b, onInvoice, elsewhere])),
      ).toEqual({ ok: true });
      expect(await copied()).toEqual(["A", "B"]);
      await asA(() => markCopied(other.id, [elsewhere]));
      expect(await copied()).toEqual(["A", "B", "E"]);
      // The next copy replaces the last one on this deal, and only on this deal.
      await asA(() => markCopied(deal.id, [c]));
      expect(await copied()).toEqual(["C", "E"]);
      await asA(() => markCopied(deal.id, []));
      expect(await copied()).toEqual(["E"]);
      await expect(
        asA(() => markCopied(deal.id, ["not-an-id"])),
      ).rejects.toBeInstanceOf(ZodError);

      // A copied line can still be edited until an invoice covers it, and
      // reads back with its time as text. (A new amount or wording clears the
      // mark: see the test on that.)
      await asA(() => markCopied(deal.id, [a]));
      expect(
        await asA(() => editWork(a, { rate_name: "Coaching" })),
      ).toMatchObject({
        rate_name: "Coaching",
        copied_at: expect.stringMatching(ISO_TIME),
      });
    });

    it("keeps rates and work to their owner", async () => {
      const mine = await seedOngoing(A);
      const rate = await asA(() =>
        saveRate(mine.id, {
          name: "Coaching",
          amount_cents: 15000,
          unit: "hour",
        }),
      );
      const work = await asA(() =>
        addWork(mine.id, {
          worked_on: "2026-10-14",
          description: "Coaching",
          amount_cents: 15000,
        }),
      );
      // The test login skips row security, so this checks the queries' own scoping.
      const attempts: Attempt[] = [
        () =>
          saveRate(mine.id, { name: "Theirs", amount_cents: 1, unit: "flat" }),
        () =>
          saveRate(mine.id, {
            id: rate.id,
            name: "Theirs",
            amount_cents: 1,
            unit: "flat",
          }),
        () => removeRate(rate.id),
        () =>
          addWork(mine.id, {
            worked_on: "2026-10-14",
            description: "Theirs",
            amount_cents: 1,
          }),
        () => editWork(work.id, { amount_cents: 1 }),
        () => removeWork(work.id),
        () => markCopied(mine.id, [work.id]),
      ];
      for (const attempt of attempts)
        await expect(asB(attempt)).rejects.toMatchObject({ status: 404 });
      expect(await ratesOf(mine.id)).toEqual([
        { name: "Coaching", amount_cents: 15000, unit: "hour" },
      ]);
      expect(await workOf(mine.id)).toEqual([
        expect.objectContaining({
          description: "Coaching",
          amount_cents: 15000,
          copied: false,
        }),
      ]);
    });

    it("rejects rates and work that make no sense before they reach the database", async () => {
      const deal = await seedOngoing(A);
      const rate = { name: "Coaching", amount_cents: 15000, unit: "hour" };
      const work = {
        worked_on: "2026-10-14",
        description: "Coaching",
        amount_cents: 15000,
      };
      const badRates = [
        { ...rate, amount_cents: -1 },
        { ...rate, amount_cents: 1.5 },
        { ...rate, amount_cents: 1_000_000_000_001 },
        { ...rate, unit: "week" },
        { ...rate, name: "   " },
        { ...rate, name: "x".repeat(81) },
        { ...rate, id: "not-an-id" },
        { ...rate, currency: "EUR" },
      ];
      for (const bad of badRates)
        await expect(
          asA(() => saveRate(deal.id, bad)),
          JSON.stringify(bad),
        ).rejects.toBeInstanceOf(ZodError);
      const badWork = [
        { ...work, worked_on: "2026-13-45" },
        { ...work, worked_on: "14/10/2026" },
        { ...work, description: "  " },
        { ...work, description: "x".repeat(501) },
        { ...work, amount_cents: -1 },
        { ...work, amount_cents: 12.5 },
        { ...work, quantity: 0 },
        { ...work, quantity: -1 },
        { ...work, quantity: 1.234 },
        { ...work, quantity: 100_000_000 },
        { ...work, quantity: "lots" },
        { ...work, rate_name: "x".repeat(81) },
        // The work is in the deal's currency; the caller doesn't pick one.
        { ...work, currency: "EUR" },
      ];
      for (const bad of badWork)
        await expect(
          asA(() => addWork(deal.id, bad)),
          JSON.stringify(bad),
        ).rejects.toBeInstanceOf(ZodError);
      await expect(
        asA(() => saveRate("not-an-id", rate)),
      ).rejects.toBeInstanceOf(ZodError);
      expect(await ratesOf(deal.id)).toEqual([]);
      expect(await workOf(deal.id)).toEqual([]);

      // The edges are fine: free, the longest name, the biggest amount.
      await asA(() =>
        saveRate(deal.id, {
          name: "x".repeat(80),
          amount_cents: 0,
          unit: "flat",
        }),
      );
      await asA(() =>
        addWork(deal.id, {
          ...work,
          description: "x".repeat(500),
          amount_cents: 1_000_000_000_000,
          quantity: "99999999.99",
        }),
      );

      // An edit changes what a line says, never whose it is or what it's on.
      const line = await asA(() => addWork(deal.id, work));
      const badEdits = [
        { currency: "EUR" },
        { deal_id: randomUUID() },
        { invoice_id: randomUUID() },
        { copied_at: "2026-10-14T12:00:00Z" },
        { amount_cents: -1 },
        { description: " " },
        { worked_on: "soon" },
        { quantity: 0.001 },
      ];
      for (const bad of badEdits)
        await expect(
          asA(() => editWork(line.id, bad)),
          JSON.stringify(bad),
        ).rejects.toBeInstanceOf(ZodError);
    });

    it("a re-sync never duplicates and keeps a left-out invoice left out", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      const first = waveInvoice();
      const second = waveInvoice({
        id: "inv-2",
        invoiceNumber: "1024",
        invoiceDate: "2026-09-10",
        totalCents: 45000,
        dueCents: 45000,
      });
      expect(await sync("cust-1", [first, second], "changes")).toEqual({
        upserted: 2,
        removed: 0,
      });
      const ids = await rowIds(deal.id);
      expect(ids).toHaveLength(2);
      const left = await invoiceIdOf("inv-1");
      await asA(() => setLeftOut(left, { left_out: true }));

      // The next poll and the next daily refresh bring the same two back, the
      // first of them paid by now.
      const paid = waveInvoice({
        status: "PAID",
        paidCents: 60000,
        dueCents: 0,
        modifiedAt: "2026-09-20T09:00:00.000Z",
      });
      for (const mode of ["changes", "full"] as const)
        expect(await sync("cust-1", [paid, second], mode), mode).toEqual({
          upserted: 2,
          removed: 0,
        });

      expect(await rowIds(deal.id)).toEqual(ids);
      expect(await invoicesOf(deal.id)).toEqual([
        expect.objectContaining({
          wave_invoice_id: "inv-1",
          status: "PAID",
          left_out: true,
        }),
        expect.objectContaining({
          wave_invoice_id: "inv-2",
          status: "SENT",
          left_out: false,
        }),
      ]);
      // Left out: still listed, and counted nowhere.
      const billing = await asA(() => dealBilling(deal.id));
      expect(
        billing.invoices.map((i) => [i.wave_invoice_id, i.left_out]),
      ).toEqual([
        ["inv-2", false],
        ["inv-1", true],
      ]);
      expect(billing.summary).toMatchObject({
        billedSoFarCents: 45000,
        stillOwedCents: 45000,
      });
    });

    it("a full refresh removes deleted invoices and frees their work", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      const deleted = waveInvoice({ totalCents: 30000, dueCents: 30000 });
      const kept = waveInvoice({
        id: "inv-2",
        invoiceNumber: "1024",
        invoiceDate: "2026-09-10",
        totalCents: 30000,
        dueCents: 30000,
      });
      await sync("cust-1", [deleted, kept]);
      const [a, b] = [await addLine(deal.id, "A"), await addLine(deal.id, "B")];
      await addLine(deal.id, "C");
      const doomed = await invoiceIdOf("inv-1");
      await asA(() => matchWork(doomed, { work_ids: [a.id, b.id] }));
      expect(await matchedLines(deal.id)).toEqual([
        ["A", true],
        ["B", true],
        ["C", false],
      ]);

      // A poll for changes lists only what changed, so a missing invoice
      // proves nothing.
      expect(await sync("cust-1", [kept], "changes")).toEqual({
        upserted: 1,
        removed: 0,
      });
      expect((await invoicesOf(deal.id)).map((i) => i.removed)).toEqual([
        false,
        false,
      ]);
      expect(await matchedLines(deal.id)).toEqual([
        ["A", true],
        ["B", true],
        ["C", false],
      ]);

      // The daily full list no longer has it: its work goes back to To bill.
      expect(await sync("cust-1", [kept], "full")).toEqual({
        upserted: 1,
        removed: 1,
      });
      expect(await invoicesOf(deal.id)).toEqual([
        expect.objectContaining({ wave_invoice_id: "inv-1", removed: true }),
        expect.objectContaining({ wave_invoice_id: "inv-2", removed: false }),
      ]);
      expect(await matchedLines(deal.id)).toEqual([
        ["A", false],
        ["B", false],
        ["C", false],
      ]);
      const billing = await asA(() => dealBilling(deal.id));
      expect(billing.invoices.map((i) => i.wave_invoice_id)).toEqual(["inv-2"]);
      expect(billing.summary).toMatchObject({
        billedSoFarCents: 30000,
        notBilledCount: 3,
        notBilledCents: 45000,
      });

      // It is removed once: the next full refresh has nothing new to remove.
      expect(await sync("cust-1", [kept], "full")).toEqual({
        upserted: 1,
        removed: 0,
      });

      // Listed again, it is back and counted. Its work stays in To bill.
      expect(await sync("cust-1", [deleted, kept], "full")).toEqual({
        upserted: 2,
        removed: 0,
      });
      expect((await invoicesOf(deal.id)).map((i) => i.removed)).toEqual([
        false,
        false,
      ]);
      expect((await asA(() => dealBilling(deal.id))).invoices).toHaveLength(2);
      expect(await matchedLines(deal.id)).toEqual([
        ["A", false],
        ["B", false],
        ["C", false],
      ]);
    });

    it("unlinking a customer takes its invoices off the deal and frees the work", async () => {
      const deal = await seedOngoing(A);
      const other = await seedOngoing(A, "Crestmoor Learning Hub");
      await link(
        deal.id,
        ["cust-1", "Crestmoor Learning Hub"],
        ["cust-2", "MEDstudy LLC"],
      );
      await link(other.id, ["cust-9", "Someone Else"]);
      await sync("cust-1", [
        waveInvoice({ totalCents: 30000, dueCents: 30000 }),
      ]);
      await sync("cust-2", [
        billedTo("cust-2", "MEDstudy LLC", {
          id: "inv-2",
          invoiceNumber: "2001",
          totalCents: 30000,
          dueCents: 30000,
        }),
      ]);
      await sync("cust-9", [
        billedTo("cust-9", "Someone Else", {
          id: "inv-9",
          invoiceNumber: "9001",
        }),
      ]);
      const [a, b] = [
        await addLine(deal.id, "A", 30000),
        await addLine(deal.id, "B", 30000),
      ];
      const z = await addLine(other.id, "Z", 60000);
      const [first, second, third] = [
        await invoiceIdOf("inv-1"),
        await invoiceIdOf("inv-2"),
        await invoiceIdOf("inv-9"),
      ];
      await asA(() => matchWork(first, { work_ids: [a.id] }));
      await asA(() => matchWork(second, { work_ids: [b.id] }));
      await asA(() => matchWork(third, { work_ids: [z.id] }));

      expect(await link(deal.id, ["cust-2", "MEDstudy LLC"])).toEqual({
        ok: true,
      });

      // Its invoice left the totals at once, and the work it covered is to bill
      // again.
      const billing = await asA(() => dealBilling(deal.id));
      expect(billing.invoices.map((i) => i.wave_invoice_id)).toEqual(["inv-2"]);
      expect(billing.links.map((l) => l.customer_id)).toEqual(["cust-2"]);
      expect(billing.summary).toMatchObject({
        billedSoFarCents: 30000,
        notBilledCount: 1,
        notBilledCents: 30000,
      });
      expect(await matchedLines(deal.id)).toEqual([
        ["A", false],
        ["B", true],
      ]);
      // Deleted for good, not just hidden.
      expect(
        (await invoicesOf(deal.id)).map((i) => i.wave_invoice_id),
      ).toEqual(["inv-2"]);
      // Another deal's customer, invoice and work are left as they were.
      expect(await linksOf(other.id)).toEqual([
        { customer_id: "cust-9", customer_name: "Someone Else" },
      ]);
      expect(await invoicesOf(other.id)).toHaveLength(1);
      expect(await matchedLines(other.id)).toEqual([["Z", true]]);

      // Unlinking the last one empties the deal's Wave side.
      await link(deal.id);
      expect(await linksOf(deal.id)).toEqual([]);
      expect(await invoicesOf(deal.id)).toEqual([]);
      expect(await matchedLines(deal.id)).toEqual([
        ["A", false],
        ["B", false],
      ]);
    });

    it("one deal can link two customers", async () => {
      const deal = await seedOngoing(A);
      expect(
        await link(
          deal.id,
          ["cust-2", "MEDstudy LLC"],
          ["cust-1", "Crestmoor Learning Hub"],
          // A customer ticked twice is one customer.
          ["cust-1", "Crestmoor Learning Hub"],
        ),
      ).toEqual({ ok: true });
      await sync("cust-1", [waveInvoice()]);
      await sync("cust-2", [
        billedTo("cust-2", "MEDstudy LLC", {
          id: "inv-2",
          invoiceNumber: "2001",
          invoiceDate: "2026-09-10",
          totalCents: 30000,
          dueCents: 30000,
        }),
      ]);

      const billing = await asA(() => dealBilling(deal.id));
      expect(billing.links.map((l) => l.customer_name)).toEqual([
        "Crestmoor Learning Hub",
        "MEDstudy LLC",
      ]);
      expect(billing.invoices.map((i) => i.customer_name)).toEqual([
        "MEDstudy LLC",
        "Crestmoor Learning Hub",
      ]);
      expect(billing.summary.billedSoFarCents).toBe(90000);

      // Saved again with a new name for one: the invoices stay, the name
      // changes.
      await link(
        deal.id,
        ["cust-1", "Crestmoor Learning Hub (Learning Hub)"],
        ["cust-2", "MEDstudy LLC"],
      );
      expect(await linksOf(deal.id)).toEqual([
        {
          customer_id: "cust-1",
          customer_name: "Crestmoor Learning Hub (Learning Hub)",
        },
        { customer_id: "cust-2", customer_name: "MEDstudy LLC" },
      ]);
      expect(await invoicesOf(deal.id)).toHaveLength(2);
    });

    it("matching survives a changed invoice total", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [
        waveInvoice({ totalCents: 30000, dueCents: 30000 }),
      ]);
      const [a, b] = [await addLine(deal.id, "A"), await addLine(deal.id, "B")];
      const invoice = await invoiceIdOf("inv-1");
      await asA(() => matchWork(invoice, { work_ids: [a.id, b.id] }));

      // Edited in Wave afterwards, the total is now bigger than the two lines.
      await sync(
        "cust-1",
        [
          waveInvoice({
            totalCents: 45000,
            dueCents: 45000,
            modifiedAt: "2026-08-20T10:00:00.000Z",
          }),
        ],
        "changes",
      );

      const billing = await asA(() => dealBilling(deal.id));
      expect(billing.invoices).toEqual([
        expect.objectContaining({ id: invoice, total_cents: 45000 }),
      ]);
      expect(billing.work.map((w) => w.invoice_id)).toEqual([invoice, invoice]);
      expect(billing.summary).toMatchObject({
        billedSoFarCents: 45000,
        notBilledCount: 0,
        notBilledCents: 0,
      });
    });

    it("a failed poll keeps invoices and records the error", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [
        waveInvoice(),
        waveInvoice({ id: "inv-2", invoiceNumber: "1024" }),
      ]);
      const stamps = async () =>
        (
          await pool.query(
            "SELECT last_poll_at, last_full_at, last_good_at FROM crm_deal_wave_customers WHERE customer_id='cust-1'",
          )
        ).rows[0];
      const before = await stamps();

      expect(
        await asA(() => recordWaveError("cust-1", "unavailable")),
      ).toBeUndefined();

      // The invoices are all still there, and so is the time of the last good
      // poll.
      expect(await invoicesOf(deal.id)).toHaveLength(2);
      expect(await stamps()).toEqual(before);
      const billing = await asA(() => dealBilling(deal.id));
      expect(billing.invoices).toHaveLength(2);
      expect(billing.links).toEqual([
        {
          customer_id: "cust-1",
          customer_name: "Crestmoor Learning Hub",
          last_good_at: before.last_good_at.toISOString(),
          last_error: "unavailable",
          last_error_at: expect.stringMatching(ISO_TIME),
        },
      ]);

      // Each kind is kept as given, and a customer no one has linked is
      // ignored.
      for (const kind of ["rejected", "not_found"] as const) {
        await asA(() => recordWaveError("cust-1", kind));
        expect(
          (await asA(() => dealBilling(deal.id))).links[0].last_error,
        ).toBe(kind);
      }
      await asA(() => recordWaveError("cust-nobody", "unavailable"));
      expect(await stamps()).toEqual(before);
    });

    it("a good poll stamps the customer and clears its error", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      const old = new Date("2026-01-01T00:00:00.000Z");
      await pool.query(
        `UPDATE crm_deal_wave_customers SET last_poll_at=$1, last_full_at=$1, last_good_at=$1,
           last_error='rejected', last_error_at=$1 WHERE customer_id='cust-1'`,
        [old],
      );
      const row = async () =>
        (
          await pool.query(
            "SELECT last_poll_at, last_full_at, last_good_at, last_error, last_error_at FROM crm_deal_wave_customers WHERE customer_id='cust-1'",
          )
        ).rows[0];

      // A poll for changes: polled and good now, error gone, but not a full
      // refresh.
      await sync("cust-1", [waveInvoice()], "changes");
      let stamped = await row();
      expect(stamped.last_poll_at.getTime()).toBeGreaterThan(old.getTime());
      expect(stamped.last_good_at.getTime()).toBeGreaterThan(old.getTime());
      expect(stamped.last_full_at).toEqual(old);
      expect(stamped.last_error).toBeNull();
      expect(stamped.last_error_at).toBeNull();

      await sync("cust-1", [waveInvoice()], "full");
      stamped = await row();
      expect(stamped.last_full_at.getTime()).toBeGreaterThan(old.getTime());
    });

    it("due customers: hourly polls, daily full refresh", async () => {
      const deal = await seedOngoing(A);
      const now = new Date("2026-10-17T15:17:30.000Z");
      const MIN = 60_000;
      const HOUR = 60 * MIN;
      const ago = (ms: number) => new Date(now.getTime() - ms);
      const track = (
        owner: string,
        dealId: string,
        customer_id: string,
        last_poll_at: Date | null,
        last_full_at: Date | null,
      ) =>
        add("crm_deal_wave_customers", owner, dealId, {
          customer_id,
          customer_name: customer_id,
          last_poll_at,
          last_full_at,
        });
      await track(A, deal.id, "never", null, null);
      // The poll is due from 55 minutes on (the hourly cron lands a few seconds
      // short of an hour); the full refresh from 24 hours less 5 minutes on.
      const t = (id: string, polled: Date, full: Date) =>
        track(A, deal.id, id, polled, full);
      await t("poll-just-early", ago(54 * MIN + 59_000), ago(HOUR));
      await t("poll-on-time", ago(55 * MIN), ago(24 * HOUR - 5 * MIN - 1000));
      await t("next-cron-tick", ago(59 * MIN + 55_000), ago(2 * HOUR));
      await t("full-on-time", ago(2 * HOUR), ago(24 * HOUR - 5 * MIN));
      await t("long-ago", ago(72 * HOUR), ago(72 * HOUR));

      // Deals that aren't ongoing any more, or are archived, aren't polled; nor
      // is another owner's customer.
      const fixed = await seedDeal(A, "Back to one amount");
      await track(A, fixed.id, "on-fixed-deal", null, null);
      const archived = await seedOngoing(A, "Archived partner");
      await track(A, archived.id, "on-archived-deal", null, null);
      await pool.query("UPDATE crm_deals SET archived_at=now() WHERE id=$1", [
        archived.id,
      ]);
      const theirs = await seedOngoing(B, "Theirs");
      await track(B, theirs.id, "theirs", null, null);

      const due = (
        customer_id: string,
        full: boolean,
        pollAge: number | null,
      ) => ({
        customer_id,
        deal_id: deal.id,
        full,
        // The poll asks Wave for changes since 10 minutes before the last poll.
        since: pollAge === null ? null : ago(pollAge + 10 * MIN).toISOString(),
      });
      // The most overdue first, and a customer never polled before anyone.
      expect(await asA(() => dueWaveCustomers(now))).toEqual([
        due("never", true, null),
        due("long-ago", true, 72 * HOUR),
        due("full-on-time", true, 2 * HOUR),
        due("next-cron-tick", false, 59 * MIN + 55_000),
        due("poll-on-time", false, 55 * MIN),
      ]);
      expect(await asB(() => dueWaveCustomers(now))).toEqual([
        {
          customer_id: "theirs",
          deal_id: theirs.id,
          full: true,
          since: null,
        },
      ]);
    });

    it("reads a deal's billing back as numbers and text, summed for today in New York", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      const september = waveInvoice({
        invoiceDate: "2026-09-10",
        totalCents: 100000,
        dueCents: 100000,
        lines: [
          {
            description: "Coaching, 4 hours",
            quantity: "4",
            totalCents: 100000,
          },
        ],
      });
      const october = waveInvoice({
        id: "inv-2",
        invoiceNumber: "1024",
        invoiceDate: "2026-10-20",
        dueDate: null,
        totalCents: 50000,
        paidCents: 20000,
        dueCents: 30000,
        status: "PARTIAL",
        viewUrl: null,
        lines: [],
      });
      await sync("cust-1", [september, october]);
      const rate = await asA(() =>
        saveRate(deal.id, {
          name: "Coaching",
          amount_cents: 15000,
          unit: "hour",
        }),
      );
      const open = await addLine(deal.id, "Open work", 22500);

      // 10:00 pm on October 31 in New York is already November 1 in UTC.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-01T02:00:00.000Z"));
      let billing;
      try {
        billing = await asA(() => dealBilling(deal.id));
      } finally {
        vi.useRealTimers();
      }

      expect(billing.rates).toEqual([rate]);
      expect(billing.work).toEqual([open]);
      expect(billing.invoices).toEqual([
        {
          id: await invoiceIdOf("inv-2"),
          deal_id: deal.id,
          wave_invoice_id: "inv-2",
          wave_customer_id: "cust-1",
          customer_name: "Crestmoor Learning Hub",
          invoice_number: "1024",
          invoice_date: "2026-10-20",
          due_date: null,
          status: "PARTIAL",
          currency: "USD",
          total_cents: 50000,
          paid_cents: 20000,
          due_cents: 30000,
          view_url: null,
          lines: [],
          left_out: false,
          removed_at: null,
        },
        {
          id: await invoiceIdOf("inv-1"),
          deal_id: deal.id,
          wave_invoice_id: "inv-1",
          wave_customer_id: "cust-1",
          customer_name: "Crestmoor Learning Hub",
          invoice_number: "1023",
          invoice_date: "2026-09-10",
          due_date: "2026-09-13",
          status: "SENT",
          currency: "USD",
          total_cents: 100000,
          paid_cents: 0,
          due_cents: 100000,
          view_url: "https://next.waveapps.com/invoices/inv-1",
          lines: [
            {
              description: "Coaching, 4 hours",
              quantity: "4",
              total_cents: 100000,
            },
          ],
          left_out: false,
          removed_at: null,
        },
      ]);
      expect(billing.links).toEqual([
        {
          customer_id: "cust-1",
          customer_name: "Crestmoor Learning Hub",
          last_good_at: expect.stringMatching(ISO_TIME),
          last_error: null,
          last_error_at: null,
        },
      ]);
      // October hasn't finished in New York, so September is the only complete
      // month.
      expect(billing.summary).toMatchObject({
        averageMonthlyCents: 100000,
        averageSince: "2026-09",
        billedSoFarCents: 150000,
        stillOwedCents: 130000,
        notBilledCents: 22500,
        notBilledCount: 1,
      });
    });

    it("editing a copied line's amount or wording clears its copied mark, but re-sending them doesn't", async () => {
      const deal = await seedOngoing(A);
      const [a, b, c, d] = [
        await addLine(deal.id, "A"),
        await addLine(deal.id, "B"),
        await addLine(deal.id, "C"),
        await addLine(deal.id, "D"),
      ];
      await asA(() => markCopied(deal.id, [a.id, b.id, c.id, d.id]));
      const copied = async () =>
        (
          await pool.query(
            "SELECT description FROM crm_deal_work WHERE copied_at IS NOT NULL ORDER BY description",
          )
        ).rows.map((row) => row.description);
      expect(await copied()).toEqual(["A", "B", "C", "D"]);

      // The edit form may send every field back. Unchanged, they leave the copy
      // as it was.
      await asA(() =>
        editWork(a.id, {
          worked_on: "2026-08-12",
          description: " A ",
          amount_cents: 15000,
          rate_name: null,
          quantity: null,
        }),
      );
      // The rate and quantity are only what the amount was filled from.
      await asA(() => editWork(a.id, { rate_name: "Coaching", quantity: 1 }));
      expect(await copied()).toEqual(["A", "B", "C", "D"]);

      // A new amount or new wording means the copy is out of date.
      expect(
        (await asA(() => editWork(b.id, { amount_cents: 16000 }))).copied_at,
      ).toBeNull();
      expect(
        (await asA(() => editWork(c.id, { description: "C, revised" })))
          .copied_at,
      ).toBeNull();
      // One field the same and the other changed is a change.
      expect(
        (
          await asA(() =>
            editWork(d.id, { amount_cents: 15000, description: "D, revised" }),
          )
        ).copied_at,
      ).toBeNull();
      expect(await copied()).toEqual(["A"]);
    });

    it("leaving an invoice out frees its work, and counting it again matches nothing", async () => {
      const deal = await seedOngoing(A);
      const elsewhere = await seedOngoing(A, "Crestmoor Learning Hub");
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [waveInvoice()]);
      const invoice = await invoiceIdOf("inv-1");
      const [a, b] = [
        await addLine(deal.id, "A", 30000),
        await addLine(deal.id, "B", 30000),
      ];
      await asA(() => matchWork(invoice, { work_ids: [a.id, b.id] }));
      // The database ties a line to its invoice by owner only, so only this
      // deal's own lines may be freed. This one is another deal's.
      const stray = (
        await add("crm_deal_work", A, elsewhere.id, {
          description: "Stray",
          invoice_id: invoice,
        })
      ).rows[0];

      expect(await asA(() => setLeftOut(invoice, { left_out: true }))).toEqual({
        ok: true,
      });
      expect(await matchedLines(deal.id)).toEqual([
        ["A", false],
        ["B", false],
      ]);
      expect(
        (
          await pool.query("SELECT invoice_id FROM crm_deal_work WHERE id=$1", [
            stray.id,
          ])
        ).rows[0].invoice_id,
      ).toBe(invoice);
      let billing = await asA(() => dealBilling(deal.id));
      expect(billing.invoices).toEqual([
        expect.objectContaining({ id: invoice, left_out: true }),
      ]);
      expect(billing.summary).toMatchObject({
        billedSoFarCents: 0,
        notBilledCount: 2,
        notBilledCents: 60000,
      });

      // Leaving it out twice is the same as once. Counting it again re-matches
      // nothing: the lines stay in To bill until they are ticked again.
      await asA(() => setLeftOut(invoice, { left_out: true }));
      expect(
        await asA(() => setLeftOut(invoice, { left_out: false })),
      ).toEqual({ ok: true });
      expect(await matchedLines(deal.id)).toEqual([
        ["A", false],
        ["B", false],
      ]);
      billing = await asA(() => dealBilling(deal.id));
      expect(billing.summary).toMatchObject({
        billedSoFarCents: 60000,
        notBilledCount: 2,
      });
    });

    it("matches exactly the ticked lines, and only the deal's own", async () => {
      const deal = await seedOngoing(A);
      const other = await seedOngoing(A, "Crestmoor Learning Hub");
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [
        waveInvoice(),
        waveInvoice({ id: "inv-2", invoiceNumber: "1024" }),
      ]);
      const [first, second] = [
        await invoiceIdOf("inv-1"),
        await invoiceIdOf("inv-2"),
      ];
      const [a, b, c, d] = [
        await addLine(deal.id, "A"),
        await addLine(deal.id, "B"),
        await addLine(deal.id, "C"),
        await addLine(deal.id, "D"),
      ];
      const foreign = await addLine(other.id, "Foreign");
      const invoiceOf = async (description: string) =>
        (
          await pool.query(
            "SELECT invoice_id FROM crm_deal_work WHERE description=$1",
            [description],
          )
        ).rows[0].invoice_id;

      expect(
        await asA(() => matchWork(first, { work_ids: [a.id, b.id, c.id] })),
      ).toEqual({ ok: true });
      expect(await matchedLines(deal.id)).toEqual([
        ["A", true],
        ["B", true],
        ["C", true],
        ["D", false],
      ]);
      expect(await invoiceOf("A")).toBe(first);

      // Saved again, the ticks are the whole picture: A stays, D joins (named
      // twice, still one line), B and C come off.
      await asA(() => matchWork(first, { work_ids: [a.id, d.id, d.id] }));
      expect(await matchedLines(deal.id)).toEqual([
        ["A", true],
        ["B", false],
        ["C", false],
        ["D", true],
      ]);

      // Nothing moves when a line asked for can't be matched.
      await expect(
        asA(() => matchWork(second, { work_ids: [b.id, a.id] })),
      ).rejects.toMatchObject({
        status: 409,
        message: "This work is already on invoice #1023. Untick it there first.",
      });
      await expect(
        asA(() => matchWork(second, { work_ids: [b.id, foreign.id] })),
      ).rejects.toMatchObject({
        status: 409,
        message: "That work belongs to another deal.",
      });
      await expect(
        asA(() => matchWork(second, { work_ids: [b.id, randomUUID()] })),
      ).rejects.toMatchObject({ status: 404, message: "Work not found." });
      expect(await matchedLines(deal.id)).toEqual([
        ["A", true],
        ["B", false],
        ["C", false],
        ["D", true],
      ]);
      expect(await invoiceOf("A")).toBe(first);
      expect(await matchedLines(other.id)).toEqual([["Foreign", false]]);

      // An empty list unticks everything on the invoice.
      await asA(() => matchWork(first, { work_ids: [] }));
      expect((await matchedLines(deal.id)).map(([, on]) => on)).toEqual([
        false,
        false,
        false,
        false,
      ]);
    });

    it("won't match work to an invoice that's left out, gone, a draft or in another currency", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      const out = waveInvoice();
      const gone = waveInvoice({ id: "inv-2", invoiceNumber: "1024" });
      const fine = waveInvoice({ id: "inv-3", invoiceNumber: "1025" });
      const draft = waveInvoice({
        id: "inv-4",
        invoiceNumber: "1026",
        status: "DRAFT",
      });
      const canadian = waveInvoice({
        id: "inv-5",
        invoiceNumber: "1027",
        currency: "CAD",
      });
      await sync("cust-1", [out, gone, fine, draft, canadian]);
      const [outId, goneId, draftId, canadianId] = [
        await invoiceIdOf("inv-1"),
        await invoiceIdOf("inv-2"),
        await invoiceIdOf("inv-4"),
        await invoiceIdOf("inv-5"),
      ];
      const line = await addLine(deal.id, "A");
      await asA(() => setLeftOut(outId, { left_out: true }));
      // Wave's full list no longer has the second one.
      await sync("cust-1", [out, fine, draft, canadian], "full");

      // Left out or gone: refused whatever the list says, the empty one too.
      for (const work_ids of [[line.id], []]) {
        await expect(
          asA(() => matchWork(outId, { work_ids })),
        ).rejects.toMatchObject({
          status: 409,
          message: "This invoice is left out. Count it first.",
        });
        await expect(
          asA(() => matchWork(goneId, { work_ids })),
        ).rejects.toMatchObject({ status: 404, message: "Invoice not found." });
      }
      await expect(
        asA(() => setLeftOut(goneId, { left_out: true })),
      ).rejects.toMatchObject({ status: 404, message: "Invoice not found." });
      expect(await matchedLines(deal.id)).toEqual([["A", false]]);

      // A draft isn't counted as billed, and nor is an invoice in a currency
      // other than the deal's, so work matched to either would be billed
      // nowhere. Naming lines is refused before anything is written.
      const draftMessage =
        "This invoice is still a draft in Wave. Match work once it's approved or sent.";
      const currencyMessage =
        "This invoice is in CAD, and this deal's work is in USD.";
      for (const [invoice, message] of [
        [draftId, draftMessage],
        [canadianId, currencyMessage],
      ])
        await expect(
          asA(() => matchWork(invoice, { work_ids: [line.id] })),
          message,
        ).rejects.toMatchObject({ status: 409, message });
      expect(await matchedLines(deal.id)).toEqual([["A", false]]);

      // Once the draft is approved or sent, it takes work as any invoice does.
      const sent = { ...draft, status: "SENT" };
      await sync("cust-1", [sent], "changes");

      // If Wave later brings an invoice with work on it back as a draft, or in
      // another currency, that work would be billed nowhere, so the sync sets
      // it free (the next test goes into that). Naming lines is refused again,
      // and an empty list, which only frees lines, still works.
      for (const [change, message] of [
        [{ status: "DRAFT" }, draftMessage],
        [{ currency: "CAD" }, currencyMessage],
      ] as const) {
        await asA(() => matchWork(draftId, { work_ids: [line.id] }));
        expect(await matchedLines(deal.id)).toEqual([["A", true]]);
        await sync("cust-1", [{ ...sent, ...change }], "changes");
        expect(await matchedLines(deal.id)).toEqual([["A", false]]);
        await expect(
          asA(() => matchWork(draftId, { work_ids: [line.id] })),
          message,
        ).rejects.toMatchObject({ status: 409, message });
        expect(await matchedLines(deal.id)).toEqual([["A", false]]);
        expect(
          await asA(() => matchWork(draftId, { work_ids: [] })),
        ).toEqual({ ok: true });
        await sync("cust-1", [sent], "changes");
      }

      // Counted again, a left-out invoice takes work too.
      await asA(() => setLeftOut(outId, { left_out: false }));
      await asA(() => matchWork(outId, { work_ids: [line.id] }));
      expect(await matchedLines(deal.id)).toEqual([["A", true]]);
    });

    it("work matched to an invoice that turns draft or changes currency goes back to To bill", async () => {
      const deal = await seedOngoing(A);
      const other = await seedOngoing(A, "Crestmoor Learning Hub");
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      const first = waveInvoice({ totalCents: 30000, dueCents: 30000 });
      const second = waveInvoice({
        id: "inv-2",
        invoiceNumber: "1024",
        totalCents: 30000,
        dueCents: 30000,
      });
      await sync("cust-1", [first, second]);
      const [a, b] = [
        await addLine(deal.id, "A", 30000),
        await addLine(deal.id, "B", 30000),
      ];
      const foreign = await addLine(other.id, "Foreign", 30000);
      const [firstId, secondId] = [
        await invoiceIdOf("inv-1"),
        await invoiceIdOf("inv-2"),
      ];

      // A poll for changes and the daily full list both bring the change.
      for (const mode of ["changes", "full"] as const)
        for (const change of [
          { status: "DRAFT" },
          { currency: "CAD" },
        ] as const) {
          const name = `${mode}, ${JSON.stringify(change)}`;
          await pool.query("UPDATE crm_deal_work SET invoice_id=NULL");
          await asA(() => matchWork(firstId, { work_ids: [a.id] }));
          await asA(() => matchWork(secondId, { work_ids: [b.id] }));
          // A line of another deal on the same invoice: the database would
          // allow it, though nothing in the app makes one.
          await pool.query(
            "UPDATE crm_deal_work SET invoice_id=$2 WHERE id=$1",
            [foreign.id, firstId],
          );

          await sync("cust-1", [{ ...first, ...change }, second], mode);

          // The first invoice counts nowhere now, so its work is to bill
          // again. The second invoice and the other deal's line are as they
          // were.
          expect(await matchedLines(deal.id), name).toEqual([
            ["A", false],
            ["B", true],
          ]);
          expect(await matchedLines(other.id), name).toEqual([
            ["Foreign", true],
          ]);
          const { summary } = await asA(() => dealBilling(deal.id));
          expect(summary, name).toMatchObject({
            billedSoFarCents: 30000,
            notBilledCount: 1,
            notBilledCents: 30000,
          });

          // Counted again, it takes back nothing by itself.
          await sync("cust-1", [first, second], mode);
          expect(await matchedLines(deal.id), name).toEqual([
            ["A", false],
            ["B", true],
          ]);
        }
    });

    it("an invoice Wave moves to another customer follows it to that customer's deal", async () => {
      const one = await seedOngoing(A, "MEDstudy");
      const two = await seedOngoing(A, "Crestmoor Learning Hub");
      await link(one.id, ["cust-1", "MEDstudy LLC"]);
      await link(two.id, ["cust-2", "Crestmoor Learning Hub"]);
      const medstudy = { id: "cust-1", name: "MEDstudy LLC" };
      const crestmoor = { id: "cust-2", name: "Crestmoor Learning Hub" };
      const leftOut = waveInvoice({
        id: "inv-left",
        invoiceNumber: "1031",
        customer: medstudy,
      });
      const matched = waveInvoice({
        id: "inv-matched",
        invoiceNumber: "1032",
        totalCents: 30000,
        dueCents: 30000,
        customer: medstudy,
      });
      const gone = waveInvoice({
        id: "inv-gone",
        invoiceNumber: "1033",
        customer: medstudy,
      });
      await sync("cust-1", [leftOut, matched, gone]);
      const [a, b] = [await addLine(one.id, "A"), await addLine(one.id, "B")];
      const [leftOutId, matchedId] = [
        await invoiceIdOf("inv-left"),
        await invoiceIdOf("inv-matched"),
      ];
      await asA(() => matchWork(matchedId, { work_ids: [a.id, b.id] }));
      await asA(() => setLeftOut(leftOutId, { left_out: true }));
      // Wave's full list for the first customer no longer has the third one.
      await sync("cust-1", [leftOut, matched], "full");
      expect(
        (await invoicesOf(one.id)).map((i) => [i.wave_invoice_id, i.removed]),
      ).toEqual([
        ["inv-gone", true],
        ["inv-left", false],
        ["inv-matched", false],
      ]);
      const ids = await rowIds(one.id);

      // Now Wave lists all three under the second customer.
      const moved = [leftOut, matched, gone].map((i) => ({
        ...i,
        customer: crestmoor,
      }));
      expect(await sync("cust-2", moved, "changes")).toEqual({
        upserted: 3,
        removed: 0,
      });

      // The same rows are on the second deal, billed to the second customer.
      // The left-out one is still left out, and the removed one is back.
      expect(await invoicesOf(one.id)).toEqual([]);
      expect(await rowIds(two.id)).toEqual(ids);
      expect(await invoicesOf(two.id)).toEqual([
        expect.objectContaining({
          wave_invoice_id: "inv-gone",
          wave_customer_id: "cust-2",
          customer_name: "Crestmoor Learning Hub",
          left_out: false,
          removed: false,
        }),
        expect.objectContaining({
          wave_invoice_id: "inv-left",
          wave_customer_id: "cust-2",
          customer_name: "Crestmoor Learning Hub",
          left_out: true,
          removed: false,
        }),
        expect.objectContaining({
          wave_invoice_id: "inv-matched",
          wave_customer_id: "cust-2",
          customer_name: "Crestmoor Learning Hub",
          left_out: false,
          removed: false,
        }),
      ]);
      // The first deal's work that was on it is back in To bill, and still the
      // first deal's.
      expect(await matchedLines(one.id)).toEqual([
        ["A", false],
        ["B", false],
      ]);
      const first = await asA(() => dealBilling(one.id));
      expect(first.invoices).toEqual([]);
      expect(first.summary).toMatchObject({
        billedSoFarCents: 0,
        notBilledCount: 2,
        notBilledCents: 30000,
      });
      const second = await asA(() => dealBilling(two.id));
      expect(second.invoices).toHaveLength(3);
      expect(second.summary.billedSoFarCents).toBe(90000);

      // The first customer's next full list doesn't have them. Nothing flips
      // back.
      expect(await sync("cust-1", [], "full")).toEqual({
        upserted: 0,
        removed: 0,
      });
      expect(await rowIds(two.id)).toEqual(ids);
      expect((await invoicesOf(two.id)).map((i) => i.removed)).toEqual([
        false,
        false,
        false,
      ]);
    });

    it("writes nothing for a customer that was unlinked while Wave was being read", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [waveInvoice()]);
      await link(deal.id);

      for (const mode of ["changes", "full"] as const)
        expect(
          await sync("cust-1", [waveInvoice({ id: "inv-2" })], mode),
          mode,
        ).toEqual({ upserted: 0, removed: 0 });
      expect(await sync("cust-never-linked", [waveInvoice()])).toEqual({
        upserted: 0,
        removed: 0,
      });
      expect(await invoicesOf(deal.id)).toEqual([]);
      expect(
        (await pool.query("SELECT count(*)::int AS n FROM crm_deal_invoices"))
          .rows[0].n,
      ).toBe(0);
    });

    it("won't take a Wave customer another deal already has, and says whose it is", async () => {
      const one = await seedOngoing(A, "MEDstudy");
      const two = await seedOngoing(A, "Crestmoor Learning Hub");
      await link(one.id, ["cust-1", "Crestmoor Learning Hub LLC"]);
      await link(two.id, ["cust-2", "MEDstudy LLC"]);
      await sync("cust-2", [
        billedTo("cust-2", "MEDstudy LLC", {
          id: "inv-2",
          invoiceNumber: "2001",
        }),
      ]);

      // The second deal asks for the first one's customer and a new one, and
      // drops its own.
      await expect(
        link(
          two.id,
          ["cust-3", "New Customer"],
          ["cust-1", "Crestmoor Learning Hub LLC"],
        ),
      ).rejects.toMatchObject({
        status: 409,
        message: "That Wave customer is already connected to MEDstudy.",
      });
      // Nothing happened: not the new customer, and not the drop.
      expect(await linksOf(one.id)).toEqual([
        { customer_id: "cust-1", customer_name: "Crestmoor Learning Hub LLC" },
      ]);
      expect(await linksOf(two.id)).toEqual([
        { customer_id: "cust-2", customer_name: "MEDstudy LLC" },
      ]);
      expect(await invoicesOf(two.id)).toHaveLength(1);

      // Once the first deal lets it go, the second can have it.
      await link(one.id);
      await link(two.id, ["cust-1", "Crestmoor Learning Hub LLC"]);
      expect(await linksOf(two.id)).toEqual([
        { customer_id: "cust-1", customer_name: "Crestmoor Learning Hub LLC" },
      ]);
    });

    it("gives the same refusal when another request takes the customer a moment too late", async () => {
      const one = await seedOngoing(A, "MEDstudy");
      const two = await seedOngoing(A, "Crestmoor Learning Hub");
      await link(one.id, ["cust-keep", "Kept"]);
      // Another request has linked cust-race to the other deal, but has not
      // committed yet.
      const rival = new Client({ connectionString: process.env.DATABASE_URL });
      await rival.connect();
      try {
        await rival.query("BEGIN");
        await rival.query(
          "INSERT INTO crm_deal_wave_customers(user_id,deal_id,customer_id,customer_name) VALUES($1,$2,'cust-race','Raced')",
          [A, two.id],
        );
        const outcome = link(one.id, ["cust-race", "Raced"]).then(
          () => null,
          (error: unknown) => error,
        );
        // Wait until the link is stuck behind the other request's row, so that
        // nothing it checked first could have seen it.
        for (let tries = 0; ; tries += 1) {
          const stuck = await rival.query(
            "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%INSERT INTO crm_deal_wave_customers%'",
          );
          if (stuck.rowCount) break;
          if (tries >= 250)
            throw new Error(
              "The link never waited on the other request's row.",
            );
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await rival.query("COMMIT");
        expect(await outcome).toMatchObject({
          status: 409,
          message: "That Wave customer is already connected to Crestmoor Learning Hub.",
        });
      } finally {
        await rival.end();
      }
      // The whole request was undone: cust-keep, which it dropped, is still
      // linked.
      expect(await linksOf(one.id)).toEqual([
        { customer_id: "cust-keep", customer_name: "Kept" },
      ]);
      expect(await linksOf(two.id)).toEqual([
        { customer_id: "cust-race", customer_name: "Raced" },
      ]);
    });

    it("deleting a deal lets go of its Wave customers, so the next deal can take them", async () => {
      const old = await seedOngoing(A, "Career Coaching 2026");
      const next = await seedOngoing(A, "Career Coaching 2027");
      const other = await seedOngoing(A, "Someone else's partnership");
      await link(old.id, ["cust-1", "Crestmoor Learning Hub"]);
      await link(other.id, ["cust-9", "Someone Else"]);
      await sync("cust-9", [
        billedTo("cust-9", "Someone Else", {
          id: "inv-9",
          invoiceNumber: "9001",
        }),
      ]);
      const leftOut = waveInvoice();
      const matched = waveInvoice({
        id: "inv-2",
        invoiceNumber: "1024",
        invoiceDate: "2026-09-10",
        totalCents: 45000,
        dueCents: 45000,
      });
      await sync("cust-1", [leftOut, matched]);
      const line = await addLine(old.id, "Coaching", 45000);
      const [leftOutId, matchedId] = [
        await invoiceIdOf("inv-1"),
        await invoiceIdOf("inv-2"),
      ];
      await asA(() => matchWork(matchedId, { work_ids: [line.id] }));
      await asA(() => setLeftOut(leftOutId, { left_out: true }));
      // Two hours on, both customers are due for their hourly check.
      const now = new Date(Date.now() + 2 * 60 * 60_000);
      const dueIds = async () =>
        (await asA(() => dueWaveCustomers(now)))
          .map((d) => d.customer_id)
          .sort();
      expect(await dueIds()).toEqual(["cust-1", "cust-9"]);
      // The customer is held while the deal is live.
      await expect(
        link(next.id, ["cust-1", "Crestmoor Learning Hub"]),
      ).rejects.toMatchObject({
        status: 409,
        message: "That Wave customer is already connected to Career Coaching 2026.",
      });

      expect(
        await asA(() => deleteRecords("deals", { ids: [old.id] })),
      ).toEqual({
        deleted: [{ id: old.id, name: "Career Coaching 2026" }],
        kept: [],
      });

      // Nothing is left to check for the archived deal, and its invoices and
      // work stay where they were.
      expect(await dueIds()).toEqual(["cust-9"]);
      expect(await linksOf(old.id)).toEqual([]);
      expect((await invoicesOf(old.id)).map((i) => i.wave_invoice_id)).toEqual([
        "inv-1",
        "inv-2",
      ]);
      expect(await matchedLines(old.id)).toEqual([["Coaching", true]]);
      // Another deal's customer is not let go with it, and deleting again
      // changes nothing.
      expect(await linksOf(other.id)).toEqual([
        { customer_id: "cust-9", customer_name: "Someone Else" },
      ]);
      expect(
        await asA(() => deleteRecords("deals", { ids: [old.id] })),
      ).toEqual({ deleted: [], kept: [] });
      expect(await linksOf(other.id)).toHaveLength(1);

      // The next deal takes the customer without a refusal.
      expect(await link(next.id, ["cust-1", "Crestmoor Learning Hub"])).toEqual({
        ok: true,
      });
      expect(await linksOf(next.id)).toEqual([
        { customer_id: "cust-1", customer_name: "Crestmoor Learning Hub" },
      ]);

      // Wave's next full list moves both invoices to it. The left-out one stays
      // left out, and the archived deal's work on the other is to bill again.
      expect(await sync("cust-1", [leftOut, matched], "full")).toEqual({
        upserted: 2,
        removed: 0,
      });
      expect(await invoicesOf(old.id)).toEqual([]);
      expect(await invoicesOf(next.id)).toEqual([
        expect.objectContaining({
          wave_invoice_id: "inv-1",
          wave_customer_id: "cust-1",
          left_out: true,
          removed: false,
        }),
        expect.objectContaining({
          wave_invoice_id: "inv-2",
          wave_customer_id: "cust-1",
          left_out: false,
          removed: false,
        }),
      ]);
      expect(await matchedLines(old.id)).toEqual([["Coaching", false]]);
      const billing = await asA(() => dealBilling(next.id));
      expect(billing.summary).toMatchObject({ billedSoFarCents: 45000 });
      expect(billing.links.map((l) => l.customer_id)).toEqual(["cust-1"]);

      // Undo brings the deal back without the customer it let go.
      expect(
        await asA(() => restoreRecords("deals", { ids: [old.id] })),
      ).toEqual({ restored: [{ id: old.id, name: "Career Coaching 2026" }] });
      expect(await linksOf(old.id)).toEqual([]);
      expect(await linksOf(next.id)).toEqual([
        { customer_id: "cust-1", customer_name: "Crestmoor Learning Hub" },
      ]);
    });

    it("refuses Wave billing on a fixed deal", async () => {
      const deal = await seedDeal(A);
      const invoice = (await add("crm_deal_invoices", A, deal.id)).rows[0];
      const attempts: Attempt[] = [
        () => dealBilling(deal.id),
        () => setWaveCustomers(deal.id, { customers: [] }),
        () => matchWork(invoice.id, { work_ids: [] }),
        () => setLeftOut(invoice.id, { left_out: true }),
      ];
      for (const attempt of attempts)
        await expect(asA(attempt)).rejects.toMatchObject({
          status: 409,
          message: "Make this deal ongoing first.",
        });
      expect(await invoicesOf(deal.id)).toEqual([
        expect.objectContaining({ left_out: false }),
      ]);
    });

    it("keeps Wave links and invoices to their owner and to live deals", async () => {
      const mine = await seedOngoing(A);
      await link(mine.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [waveInvoice()]);
      const invoice = await invoiceIdOf("inv-1");
      const attempts: Attempt[] = [
        () => dealBilling(mine.id),
        () => setWaveCustomers(mine.id, { customers: [] }),
        () => matchWork(invoice, { work_ids: [] }),
        () => setLeftOut(invoice, { left_out: true }),
      ];
      // The test login skips row security, so this checks the queries' own
      // scoping.
      for (const attempt of attempts)
        await expect(asB(attempt)).rejects.toMatchObject({ status: 404 });
      // Another owner's sync of the same Wave id finds no link of theirs.
      expect(
        await asB(() =>
          applyWaveInvoices(
            "cust-1",
            [waveInvoice({ status: "PAID" })],
            "full",
          ),
        ),
      ).toEqual({ upserted: 0, removed: 0 });
      await asB(() => recordWaveError("cust-1", "rejected"));
      expect(await invoicesOf(mine.id)).toEqual([
        expect.objectContaining({ status: "SENT", removed: false }),
      ]);
      expect(
        (
          await pool.query(
            "SELECT last_error FROM crm_deal_wave_customers WHERE customer_id='cust-1'",
          )
        ).rows,
      ).toEqual([{ last_error: null }]);

      // An archived deal is gone to its owner too.
      await pool.query("UPDATE crm_deals SET archived_at=now() WHERE id=$1", [
        mine.id,
      ]);
      for (const attempt of attempts)
        await expect(asA(attempt)).rejects.toMatchObject({ status: 404 });
    });

    it("rejects Wave input that makes no sense before it reaches the database", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [waveInvoice()]);
      const invoice = await invoiceIdOf("inv-1");
      const customer = { id: "cust-2", name: "MEDstudy LLC" };
      const customers = Array.from({ length: 21 }, (_, n) => ({
        id: `cust-${n}`,
        name: `Customer ${n}`,
      }));
      const attempts: Attempt[] = [
        () => setWaveCustomers("not-an-id", { customers: [] }),
        () => setWaveCustomers(deal.id, {}),
        () => setWaveCustomers(deal.id, { customers: customer }),
        () =>
          setWaveCustomers(deal.id, { customers: [{ ...customer, id: "  " }] }),
        () =>
          setWaveCustomers(deal.id, { customers: [{ ...customer, name: "" }] }),
        () =>
          setWaveCustomers(deal.id, {
            customers: [{ ...customer, id: "x".repeat(201) }],
          }),
        () =>
          setWaveCustomers(deal.id, {
            customers: [{ ...customer, name: "x".repeat(301) }],
          }),
        () => setWaveCustomers(deal.id, { customers: [{ id: customer.id }] }),
        () => setWaveCustomers(deal.id, { customers }),
        () => setWaveCustomers(deal.id, { customers: [], deal_id: deal.id }),
        () => matchWork("not-an-id", { work_ids: [] }),
        () => matchWork(invoice, {}),
        () => matchWork(invoice, { work_ids: ["not-an-id"] }),
        () => matchWork(invoice, { work_ids: [], left_out: true }),
        () =>
          matchWork(invoice, {
            work_ids: Array.from({ length: 501 }, () => randomUUID()),
          }),
        () => setLeftOut("not-an-id", { left_out: true }),
        () => setLeftOut(invoice, {}),
        () => setLeftOut(invoice, { left_out: "yes" }),
      ];
      for (const [n, attempt] of attempts.entries())
        await expect(asA(attempt), `attempt ${n}`).rejects.toBeInstanceOf(
          ZodError,
        );
      expect(await linksOf(deal.id)).toEqual([
        { customer_id: "cust-1", customer_name: "Crestmoor Learning Hub" },
      ]);
      expect(await invoicesOf(deal.id)).toHaveLength(1);

      // 500 lines is the most one save can name. That many unknown ones are
      // refused as unknown, not as too many.
      await expect(
        asA(() =>
          matchWork(invoice, {
            work_ids: Array.from({ length: 500 }, () => randomUUID()),
          }),
        ),
      ).rejects.toMatchObject({ status: 404, message: "Work not found." });

      // Twenty is the most a deal can link. The ticks may carry more than an id
      // and a name (the list shows each customer's email); the rest is ignored.
      await asA(() =>
        setWaveCustomers(deal.id, {
          customers: customers
            .slice(0, 20)
            .map((c) => ({ ...c, email: "billing@example.org" })),
        }),
      );
      expect(await linksOf(deal.id)).toHaveLength(20);
    });

    it("a new thread with a person on an ongoing deal in Customer links to it", async () => {
      const deal = await seedOngoing(A);
      await putIn(deal.id, "customer");
      const person = await seedPerson(A, "Dr Smith", CRESTMOOR);
      await asA(() => linkDealPerson(deal.id, person.id));

      await arrives(CRESTMOOR, "thread-1");

      expect(await threadDeal("thread-1")).toEqual({
        deal_id: deal.id,
        deal_link_source: "rule",
      });
    });

    it("the same deal in Parked collects nothing", async () => {
      const deal = await seedOngoing(A);
      await putIn(deal.id, "customer");
      const person = await seedPerson(A, "Dr Smith", CRESTMOOR);
      await asA(() => linkDealPerson(deal.id, person.id));
      await arrives(CRESTMOOR, "in-customer");
      expect((await threadDeal("in-customer")).deal_id).toBe(deal.id);

      // Parked, Not a fit and archived deals stop collecting.
      await putIn(deal.id, "parked");
      await arrives(CRESTMOOR, "in-parked");
      await putIn(deal.id, "not_a_fit");
      await arrives(CRESTMOOR, "in-not-a-fit");
      await putIn(deal.id, "customer");
      await pool.query("UPDATE crm_deals SET archived_at=now() WHERE id=$1", [
        deal.id,
      ]);
      await arrives(CRESTMOOR, "archived");

      for (const thread of ["in-parked", "in-not-a-fit", "archived"])
        expect(await threadDeal(thread), thread).toEqual(NOT_LINKED);
    });

    it("linking a person to an ongoing deal in Customer re-links their past threads", async () => {
      const deal = await seedOngoing(A);
      await putIn(deal.id, "customer");
      const person = await seedPerson(A, "Dr Smith", CRESTMOOR);
      await seedPerson(A, "Dr Jones", "jones@crestmoor.edu");
      await arrives(CRESTMOOR, "past-1");
      await arrives(CRESTMOOR, "past-2");
      await arrives("jones@crestmoor.edu", "someone-else");
      expect(await threadDeal("past-1")).toEqual(NOT_LINKED);

      await asA(() => linkDealPerson(deal.id, person.id));

      for (const thread of ["past-1", "past-2"])
        expect(await threadDeal(thread), thread).toEqual({
          deal_id: deal.id,
          deal_link_source: "rule",
        });
      expect(await threadDeal("someone-else")).toEqual(NOT_LINKED);
    });

    it("a fixed deal in Customer still collects nothing new, until it turns ongoing", async () => {
      const deal = await seedDeal(A);
      await putIn(deal.id, "customer");
      const person = await seedPerson(A, "Dr Smith", CRESTMOOR);
      await asA(() => linkDealPerson(deal.id, person.id));
      await arrives(CRESTMOOR, "while-fixed");
      expect(await threadDeal("while-fixed")).toEqual(NOT_LINKED);

      await asA(() => editRecord("deals", deal.id, { pricing: "ongoing" }));
      await arrives(CRESTMOOR, "once-ongoing");

      expect(await threadDeal("once-ongoing")).toEqual({
        deal_id: deal.id,
        deal_link_source: "rule",
      });
    });

    it("the company rule finds an ongoing deal in Customer too", async () => {
      const deal = await seedOngoing(A);
      await putIn(deal.id, "customer");
      // Dr Smith works at the deal's company but isn't linked to the deal.
      await seedPerson(A, "Dr Smith", CRESTMOOR, deal.company_id);

      await arrives(CRESTMOOR, "thread-1");
      expect(await threadDeal("thread-1")).toEqual({
        deal_id: deal.id,
        deal_link_source: "rule",
      });

      await putIn(deal.id, "parked");
      await arrives(CRESTMOOR, "thread-2");
      expect(await threadDeal("thread-2")).toEqual(NOT_LINKED);
    });

    it("the AI can't move an ongoing deal out of Customer", async () => {
      const deal = await seedOngoing(A);
      await putIn(deal.id, "customer");
      const revision = await revisionOf(deal.id);

      const move = await aiMove(deal.id, "proposal");

      expect(move).toMatchObject({
        changed: false,
        deal: { id: deal.id, stage: "customer" },
      });
      expect(await stageOf(deal.id)).toBe("customer");
      expect(await revisionOf(deal.id)).toBe(revision);
      expect(await stageEvents()).toEqual([]);
    });

    it("the AI still moves an ongoing deal between open stages", async () => {
      const deal = await seedOngoing(A);

      expect(
        await aiMove(deal.id, "proposal", "2026-10-10T12:00:00.000Z"),
      ).toMatchObject({ changed: true, deal: { stage: "proposal" } });
      expect(
        await aiMove(deal.id, "trial", "2026-10-11T12:00:00.000Z"),
      ).toMatchObject({ changed: true, deal: { stage: "trial" } });
      // Only the way out of Customer is shut. The way in is open.
      expect(
        await aiMove(deal.id, "customer", "2026-10-12T12:00:00.000Z"),
      ).toMatchObject({ changed: true, deal: { stage: "customer" } });

      expect(await stageEvents()).toEqual([
        { from_stage: "exploring", to_stage: "proposal", changed_by: "ai" },
        { from_stage: "proposal", to_stage: "trial", changed_by: "ai" },
        { from_stage: "trial", to_stage: "customer", changed_by: "ai" },
      ]);
    });

    it("leaves a hand move of an ongoing deal, and the AI's move of a fixed one, alone", async () => {
      const ongoing = await seedOngoing(A);
      const fixed = await seedDeal(A, "Fixed pilot");
      await putIn(ongoing.id, "customer");
      await putIn(fixed.id, "customer");
      const revision = await revisionOf(ongoing.id);

      expect(
        await asA(() => moveDeal(ongoing.id, { stage: "proposal", revision })),
      ).toMatchObject({ changed: true, deal: { stage: "proposal" } });
      expect(await aiMove(fixed.id, "proposal")).toMatchObject({
        changed: true,
        deal: { stage: "proposal" },
      });

      expect(await stageEvents()).toEqual([
        { from_stage: "customer", to_stage: "proposal", changed_by: "user" },
        { from_stage: "customer", to_stage: "proposal", changed_by: "ai" },
      ]);
    });

    it("an AI answer about a thread doesn't take an ongoing deal out of Customer", async () => {
      const kept = await seedOngoing(A, "Learning Hub");
      const open = await seedOngoing(A, "MEDstudy");
      await putIn(kept.id, "customer");
      await putIn(open.id, "trial");
      const smith = await seedPerson(A, "Dr Smith", CRESTMOOR);
      const jones = await seedPerson(A, "Dr Jones", "jones@crestmoor.edu");
      await asA(() => linkDealPerson(kept.id, smith.id));
      await asA(() => linkDealPerson(open.id, jones.id));
      await arrives(CRESTMOOR, "smith-thread");
      await arrives("jones@crestmoor.edu", "jones-thread");
      expect((await threadDeal("smith-thread")).deal_id).toBe(kept.id);
      expect((await threadDeal("jones-thread")).deal_id).toBe(open.id);
      await pool.query(
        "UPDATE crm_settings SET sync_enabled=true,test_drive_done_at=now() WHERE user_id=$1",
        [A],
      );
      const lease = (await asA(claimSyncLease))!;
      const sorted: Classification = {
        is_business: true,
        latest_message_kind: "human",
        relationship: "partner",
        summary: "They asked about pricing",
        label: "Pricing",
        needs_reply: true,
        followup_needed: true,
        cold_pitch: false,
        has_introduction: false,
        wait_until: null,
        wait_reason: null,
        date_needs_review: false,
        not_interested: false,
        people: [],
        deal: { deal_id: null, confidence: "low" },
        stage_change: {
          to_stage: "proposal",
          reason: "Asked for pricing",
          confidence: "high",
        },
      };

      // The same answer for both threads.
      for (const thread of ["smith-thread", "jones-thread"]) {
        const row = (
          await pool.query(
            "SELECT id, revision FROM crm_conversations WHERE external_id=$1",
            [thread],
          )
        ).rows[0];
        expect(
          await asA(() =>
            applyClassification(
              lease.owner,
              row.id,
              row.revision,
              sorted,
              "hash",
              1,
            ),
          ),
        ).toBe(true);
      }

      expect(await stageOf(open.id)).toBe("proposal");
      expect(await stageOf(kept.id)).toBe("customer");
      expect(await stageEvents()).toEqual([
        { from_stage: "trial", to_stage: "proposal", changed_by: "ai" },
      ]);
    });

    it("the board counts ongoing deals and leaves them out of totals", async () => {
      const fixed = await seedDeal(A, "Fixed pilot", {
        value_cents: 1_000_000,
      });
      const exploring = await seedOngoing(A, "MEDstudy");
      const customer = await seedOngoing(A, "Learning Hub");
      const parked = await seedOngoing(A, "Parked partnership");
      const lost = await seedOngoing(A, "Lost partnership");
      const archived = await seedOngoing(A, "Archived partnership");
      await seedOngoing(B, "Their partnership");
      await putIn(customer.id, "customer");
      await putIn(parked.id, "parked");
      await putIn(lost.id, "not_a_fit");
      await pool.query("UPDATE crm_deals SET archived_at=now() WHERE id=$1", [
        archived.id,
      ]);
      // Thirty more fill Customer past the 30 deals a column shows.
      await pool.query(
        `INSERT INTO crm_deals(user_id,company_id,name,stage,pricing)
         SELECT $1,$2,'Partnership '||n,'customer','ongoing' FROM generate_series(1,30) n`,
        [A, customer.company_id],
      );

      const result = await asA(() => board());

      // Open and Customer deals only, across the whole board and not just the
      // 30 a column shows. Parked, Not a fit, archived and the other owner's
      // deals are left out.
      expect(result.ongoing).toBe(32);
      expect((await asB(() => board())).ongoing).toBe(1);
      expect(
        [...result.totals].sort((a, b) => a.stage.localeCompare(b.stage)),
      ).toEqual([
        { stage: "customer", currency: "USD", count: 31, value_cents: "0" },
        {
          stage: "exploring",
          currency: "USD",
          count: 2,
          value_cents: "1000000",
        },
        { stage: "not_a_fit", currency: "USD", count: 1, value_cents: "0" },
        { stage: "parked", currency: "USD", count: 1, value_cents: "0" },
      ]);
      expect(result.deals.filter((d) => d.stage === "customer")).toHaveLength(
        30,
      );
      expect(result.deals.find((d) => d.id === exploring.id)).toMatchObject({
        pricing: "ongoing",
        value_cents: null,
      });
      // Billing comes for the ongoing deals on the page, parked ones included.
      const onPage = result.deals
        .filter((d) => d.pricing === "ongoing")
        .map((d) => d.id)
        .sort();
      expect(onPage).toHaveLength(33);
      expect(Object.keys(result.billing).sort()).toEqual(onPage);
      expect(fixed.id in result.billing).toBe(false);
    });

    it("adds up only one-amount deals, whatever an ongoing deal's value column holds", async () => {
      const fixed = await seedDeal(A, "Fixed pilot", {
        value_cents: 1_000_000,
      });
      // Same company as the pilot, in the same stage.
      const partnership = await asA(() =>
        createRecord("deals", {
          name: "Partnership",
          company_id: fixed.company_id,
          pricing: "ongoing",
        }),
      );
      const alone = await seedOngoing(A, "Ongoing alone");
      const customer = await seedOngoing(A, "Ongoing in Customer");
      await putIn(customer.id, "customer");
      // Nothing in the app can put a value on an ongoing deal. An old import or
      // an edit made in the database could, and the totals must not follow it.
      await pool.query(
        "UPDATE crm_deals SET value_cents=500000 WHERE id=ANY($1::uuid[])",
        [[partnership.id, alone.id, customer.id]],
      );
      expect(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM crm_deals WHERE value_cents=500000",
          )
        ).rows[0].n,
      ).toBe(3);

      const result = await asA(() => board());
      expect(
        [...result.totals].sort((a, b) => a.stage.localeCompare(b.stage)),
      ).toEqual([
        { stage: "customer", currency: "USD", count: 1, value_cents: "0" },
        {
          stage: "exploring",
          currency: "USD",
          count: 3,
          value_cents: "1000000",
        },
      ]);

      type OpenValues = Record<string, number | null>;
      const openValues = async (company: string) => {
        const row = (await asA(() => listRecords("companies", {}))).items.find(
          (item) => item.name === company,
        );
        return (row as unknown as { open_values: OpenValues }).open_values;
      };
      expect(await openValues("Fixed pilot Inc")).toEqual({ USD: 1_000_000 });
      // The ongoing deal alone adds nothing, whatever the column says.
      expect((await openValues("Ongoing alone Inc")).USD ?? null).toBeNull();
    });

    it("the board gives each ongoing deal on the page its billing, in the deal's own currency", async () => {
      const usd = await seedOngoing(A, "MEDstudy");
      const cad = await seedDeal(A, "Toronto Partners", {
        currency: "CAD",
        pricing: "ongoing",
      });
      const linked = await seedOngoing(A, "Linked, nothing yet");
      const bare = await seedOngoing(A, "No Wave yet");
      await seedDeal(A, "Fixed pilot");
      await putIn(usd.id, "customer");
      await link(usd.id, ["cust-1", "Crestmoor Learning Hub"]);
      await link(cad.id, ["cust-2", "Toronto Ed"]);
      await link(linked.id, ["cust-3", "Nothing Yet LLC"]);
      const invoice = (
        id: string,
        invoiceDate: string,
        over: Partial<WaveInvoice> = {},
      ) => waveInvoice({ id, invoiceNumber: id, invoiceDate, ...over });
      const toronto = { id: "cust-2", name: "Toronto Ed" };
      const listed = [
        invoice("aug", "2026-08-14"),
        invoice("sep", "2026-09-10", {
          status: "PAID",
          totalCents: 100000,
          paidCents: 100000,
          dueCents: 0,
        }),
        invoice("draft", "2026-09-20", {
          status: "DRAFT",
          totalCents: 5000,
          dueCents: 5000,
        }),
        invoice("cad", "2026-09-25", {
          currency: "CAD",
          totalCents: 7000,
          dueCents: 7000,
        }),
        invoice("left", "2026-08-30", { totalCents: 8888, dueCents: 8888 }),
      ];
      await sync("cust-1", [
        ...listed,
        invoice("gone", "2026-07-01", { totalCents: 9999, dueCents: 9999 }),
      ]);
      // Wave no longer lists "gone", and the user leaves "left" out.
      await sync("cust-1", listed);
      const left = await invoiceIdOf("left");
      await asA(() => setLeftOut(left, { left_out: true }));
      await sync("cust-2", [
        invoice("tor-cad", "2026-09-05", {
          customer: toronto,
          currency: "CAD",
          totalCents: 50000,
          dueCents: 50000,
        }),
        invoice("tor-usd", "2026-09-06", {
          customer: toronto,
          totalCents: 3000,
          dueCents: 3000,
        }),
      ]);
      await addLine(usd.id, "Coaching, 1.5 hours", 22500);
      await addLine(usd.id, "Workshop prep", 15000);
      const billed = await addLine(usd.id, "Already on an invoice", 10000);
      const august = await invoiceIdOf("aug");
      await asA(() => matchWork(august, { work_ids: [billed.id] }));
      await addLine(cad.id, "Coaching", 4000);

      // 11:00 am on October 17 in New York.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-10-17T15:00:00.000Z"));
      let result;
      let read;
      try {
        result = await asA(() => board());
        read = await Promise.all(
          [usd, cad, linked, bare].map((deal) =>
            asA(() => dealBilling(deal.id)),
          ),
        );
      } finally {
        vi.useRealTimers();
      }

      const nothing = {
        stillOwedCents: 0,
        overdueCount: 0,
        notBilledCents: 0,
        notBilledCount: 0,
        averageMonthlyCents: null,
        averageSince: null,
        billedSoFarCents: 0,
        years: [],
        otherCurrencyIds: [],
      };
      expect(Object.keys(result.billing).sort()).toEqual(
        [usd.id, cad.id, linked.id, bare.id].sort(),
      );
      // The counted USD invoices are August's $600 and September's $1,000,
      // which is paid. The draft, the one left out, the one Wave dropped and
      // the one in CAD add nothing, and the CAD one is listed apart.
      expect(result.billing[usd.id]).toEqual({
        linked: true,
        summary: {
          stillOwedCents: 60000,
          overdueCount: 0,
          notBilledCents: 37500,
          notBilledCount: 2,
          averageMonthlyCents: 80000,
          averageSince: "2026-08",
          billedSoFarCents: 160000,
          years: [
            {
              year: "2026",
              billedCents: 160000,
              owedCents: 60000,
              months: [
                {
                  month: "2026-09",
                  billedCents: 100000,
                  invoiceIds: [await invoiceIdOf("sep")],
                },
                {
                  month: "2026-08",
                  billedCents: 60000,
                  invoiceIds: [await invoiceIdOf("aug")],
                },
              ],
            },
          ],
          otherCurrencyIds: [await invoiceIdOf("cad")],
        },
      });
      // A CAD deal counts its CAD invoice and lists the USD one apart.
      expect(result.billing[cad.id]).toEqual({
        linked: true,
        summary: {
          stillOwedCents: 50000,
          overdueCount: 0,
          notBilledCents: 4000,
          notBilledCount: 1,
          averageMonthlyCents: 50000,
          averageSince: "2026-09",
          billedSoFarCents: 50000,
          years: [
            {
              year: "2026",
              billedCents: 50000,
              owedCents: 50000,
              months: [
                {
                  month: "2026-09",
                  billedCents: 50000,
                  invoiceIds: [await invoiceIdOf("tor-cad")],
                },
              ],
            },
          ],
          otherCurrencyIds: [await invoiceIdOf("tor-usd")],
        },
      });
      // Linked but empty reads differently from never linked.
      expect(result.billing[linked.id]).toEqual({
        linked: true,
        summary: nothing,
      });
      expect(result.billing[bare.id]).toEqual({
        linked: false,
        summary: nothing,
      });
      // The deal page reads the same numbers.
      for (const [n, deal] of [usd, cad, linked, bare].entries())
        expect(result.billing[deal.id].summary).toEqual(read[n].summary);
    });

    it("the board reads billing in one query per table, however many deals are ongoing", async () => {
      for (const n of [1, 2, 3]) {
        const deal = await seedOngoing(A, `Partnership ${n}`);
        await link(deal.id, [`cust-${n}`, `Customer ${n}`]);
        await sync(`cust-${n}`, [
          waveInvoice({
            id: `inv-${n}`,
            customer: { id: `cust-${n}`, name: `Customer ${n}` },
          }),
        ]);
        await addLine(deal.id, `Line ${n}`);
      }

      const query = vi.spyOn(Client.prototype, "query");
      let sql: string[] = [];
      try {
        await asA(() => board());
        sql = (query.mock.calls as unknown as Array<[unknown]>).map(([q]) =>
          typeof q === "string" ? q : (q as { text: string }).text,
        );
      } finally {
        query.mockRestore();
      }

      const reading = (table: string) =>
        sql.filter((text) => text.includes(table)).length;
      expect(reading("crm_deal_invoices")).toBe(1);
      expect(reading("crm_deal_work")).toBe(1);
      expect(reading("crm_deal_wave_customers")).toBe(1);
    });

    it("keeps invoices and work out of what KITT reads from the pipeline", async () => {
      const deal = await seedOngoing(A);
      await link(deal.id, ["cust-1", "Crestmoor Learning Hub"]);
      await sync("cust-1", [waveInvoice({ invoiceNumber: "WV-1023" })]);
      await addLine(deal.id, "Coaching, 1.5 hours", 22500);

      const screen = await asA(() => board());
      const kitt = await asA(() =>
        executeCrmTool(
          "crm_read",
          { view: "pipeline" },
          "session-1",
          "request-1",
        ),
      );

      // The screen gets the billing. The model gets the pipeline without it.
      expect(Object.keys(screen).sort()).toEqual([
        "billing",
        "deals",
        "ongoing",
        "stages",
        "totals",
      ]);
      expect(Object.keys(kitt as object).sort()).toEqual([
        "deals",
        "ongoing",
        "stages",
        "totals",
      ]);
      expect(kitt).toMatchObject({ ongoing: 1 });
      for (const secret of [
        "WV-1023",
        "Crestmoor Learning Hub",
        "Coaching, 1.5 hours",
        "waveapps",
      ])
        expect(JSON.stringify(kitt)).not.toContain(secret);
    });
  },
);
