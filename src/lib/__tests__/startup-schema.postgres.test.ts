import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Client } from "pg";

const OWNER = "00000000-0000-4000-8000-000000000001";

/** Every module that sets up its own schema when an instance first needs it. */
async function coldStart(): Promise<void> {
  vi.resetModules();
  const { pool } = await import("@/lib/db");
  try {
    const { runAsUser } = await import("@/lib/acting-user");
    await (await import("@/lib/settings")).getSetting("email_from_name");
    await runAsUser(OWNER, async () => {
      await (await import("@/lib/email-outbox")).listEmailOutboxItems();
      await (await import("@/lib/email-snoozes")).getEmailSnooze("thread-1");
    });
    await (await import("@/lib/email-contacts")).rememberEmailRecipients([]);
    await (await import("@/lib/email-templates")).listTemplates();
    await (await import("@/lib/hold-ownership")).ensureHoldOwnership();
    await (await import("@/lib/hold-discovery-schema")).ensureHoldDiscoveryColumns();
    await (await import("@/lib/kitt-session-schema")).ensureKittSessions();
    await (await import("@/lib/crm/schema")).ensureCrmTables();
  } finally {
    await pool.end();
  }
}

/** A save from the Settings page (PUT /api/settings), on an instance of its own. */
async function saveSettings(updates: Array<{ key: string; value: string }>): Promise<void> {
  vi.resetModules();
  const { pool } = await import("@/lib/db");
  try {
    await (await import("@/lib/settings")).updateSettings(updates);
  } finally {
    await pool.end();
  }
}

/** What the Settings page is sent (GET /api/settings: secrets masked) and what the server reads. */
async function readSettings(key: string) {
  vi.resetModules();
  const { pool } = await import("@/lib/db");
  try {
    const settings = await import("@/lib/settings");
    return {
      forBrowser: await settings.getAllSettings(false),
      onServer: await settings.getSetting(key),
    };
  } finally {
    await pool.end();
  }
}

// Runs only via scripts/test-crm-postgres.mjs, in its own empty database of
// the disposable cluster. Never point it at a shared database.
describe.skipIf(!process.env.STARTUP_SCHEMA_TEST_DATABASE_URL)(
  "startup schema against disposable Postgres",
  { timeout: 60_000 },
  () => {
    let admin: Client;
    /** Stands in for PostgREST, which reloads its schema cache on each message. */
    let postgrest: Client;
    const reloads: string[] = [];

    async function ddlSinceLastCheck(): Promise<string[]> {
      const { rows } = await admin.query<{ statement: string }>(
        "DELETE FROM test_ddl_log RETURNING statement",
      );
      return rows.map((row) => row.statement);
    }

    async function reloadsSinceLastCheck(): Promise<string[]> {
      // A round trip delivers any notification already committed.
      await postgrest.query("SELECT 1");
      return reloads.splice(0);
    }

    async function catalog() {
      const names = async (sql: string) =>
        (await admin.query<{ name: string }>(sql)).rows.map((row) => row.name);
      return {
        tables: await names(
          "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'",
        ),
        indexes: await names(
          "SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public'",
        ),
        columns: await names(
          "SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE table_schema = 'public'",
        ),
        triggers: await names(
          "SELECT tgrelid::regclass || '.' || tgname AS name FROM pg_trigger WHERE NOT tgisinternal",
        ),
        functions: await names(
          "SELECT proname AS name FROM pg_proc WHERE pronamespace = 'public'::regnamespace",
        ),
      };
    }

    beforeAll(async () => {
      const target = new URL(process.env.STARTUP_SCHEMA_TEST_DATABASE_URL!);
      if (
        process.env.DATABASE_URL !== target.toString() ||
        target.username !== "crm_test" ||
        !target.searchParams.get("host")?.includes("motion-crm-pg-")
      )
        throw new Error("Refusing non-disposable startup schema database.");

      admin = new Client({ connectionString: process.env.DATABASE_URL });
      await admin.connect();
      // What exists before any Motion code runs: auth users, chat history, and
      // holds as created before ownership and discovery (db/init.sql, older).
      await admin.query(`
        CREATE TABLE users (id UUID PRIMARY KEY, name TEXT, email TEXT);
        CREATE TABLE chat_messages (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          role TEXT, content TEXT, metadata JSONB,
          created_at TIMESTAMPTZ DEFAULT now()
        );
        CREATE TABLE holds (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          prospect_name TEXT NOT NULL,
          prospect_email TEXT,
          proposed_times JSONB NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'pending',
          google_event_ids TEXT[] NOT NULL DEFAULT '{}',
          expires_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await admin.query("INSERT INTO users (id) VALUES ($1)", [OWNER]);
      await admin.query(
        readFileSync("src/lib/__tests__/fixtures/supabase-pgrst-watch.sql", "utf8"),
      );
      // Records every DDL statement, including no-op IF NOT EXISTS ones.
      await admin.query(`
        CREATE TABLE test_ddl_log (statement TEXT NOT NULL);
        CREATE FUNCTION test_record_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO test_ddl_log (statement) VALUES (tg_tag || ': ' || left(current_query(), 120));
        END $$;
        CREATE EVENT TRIGGER test_record_ddl ON ddl_command_start
          EXECUTE FUNCTION test_record_ddl();
      `);

      postgrest = new Client({ connectionString: process.env.DATABASE_URL });
      await postgrest.connect();
      postgrest.on("notification", (message) => {
        if (message.channel === "pgrst") reloads.push(message.payload ?? "");
      });
      await postgrest.query("LISTEN pgrst");
    });

    beforeEach(async () => {
      await ddlSinceLastCheck();
      await reloadsSinceLastCheck();
    });

    afterAll(async () => {
      await postgrest?.end();
      await admin?.end();
    });

    it("builds every module's schema on the first cold start", async () => {
      await coldStart();

      const objects = await catalog();
      expect(objects.tables).toEqual(
        expect.arrayContaining([
          "settings",
          "email_outbox",
          "email_contacts",
          "email_snoozes",
          "email_templates",
          "kitt_sessions",
          "crm_templates",
          "crm_deal_removed_people",
          "crm_company_names",
          "crm_frozen_boxes",
          "crm_kept_names",
          "crm_person_links",
          "crm_intro_reads",
        ]),
      );
      expect(objects.columns).toEqual(
        expect.arrayContaining([
          "email_outbox.html_body",
          "email_outbox.attachments_json",
          "email_outbox.next_retry_at",
          "email_outbox.user_id",
          "email_outbox.bcc",
          "email_snoozes.user_id",
          "holds.user_id",
          "holds.source_message_id",
          "holds.source_thread_id",
          "holds.source_subject",
          "crm_never_track.blocked_at",
          "crm_company_names.asked_at",
          "crm_company_names.ask_tried_at",
          "crm_sync_state.last_run_report",
          "crm_sync_work.review_ids",
          "crm_conversations.pitch",
        ]),
      );
      expect(objects.indexes).toEqual(
        expect.arrayContaining([
          "idx_email_outbox_user_status",
          "idx_email_outbox_status_send_at",
          "idx_email_outbox_status_next_retry",
          "idx_email_outbox_created_at",
          "idx_email_contacts_last_used",
          "idx_email_contacts_use_count",
          "email_snoozes_user_thread_key",
          "idx_email_snoozes_until",
          "idx_email_templates_updated",
          "idx_holds_user_status",
          "holds_source_message_id_unique",
        ]),
      );
      expect(objects.indexes).not.toContain("email_snoozes_pkey");
      expect(objects.triggers).toContain("email_templates.set_email_templates_updated_at");
      expect(objects.functions).toContain("update_updated_at");
      const seeded = await admin.query(
        "SELECT value FROM settings WHERE key = 'email_from_name'",
      );
      expect(seeded.rows).toEqual([{ value: "Arturo Natella" }]);
      // The recorder and Supabase's watcher both see the work that was needed.
      expect(await ddlSinceLastCheck()).not.toEqual([]);
      expect(await reloadsSinceLastCheck()).not.toEqual([]);
    });

    /* The pitch mark is 'filtered' or 'kept' and nothing else ('skipped' is the
       sorter's own word), and a conversation starts with none. */
    it("makes the pitch mark on conversations, limited to filtered and kept", async () => {
      const { rows } = await admin.query(
        "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.crm_conversations'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%pitch%'",
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].def).toContain("filtered");
      expect(rows[0].def).toContain("kept");
      expect(rows[0].def).not.toContain("skipped");
      expect(
        (
          await admin.query(
            "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'crm_conversations' AND column_name = 'pitch'",
          )
        ).rows,
      ).toEqual([{ is_nullable: "YES" }]);
    });

    it("runs the exact checked-in pitch mark migration at startup", async () => {
      const { CRM_PITCH_MARK_SQL } = await import("@/lib/crm/pitch-schema-sql");
      expect(CRM_PITCH_MARK_SQL).toBe(
        readFileSync("supabase/migrations/20261110120000_crm_pitch_mark.sql", "utf8"),
      );
    });

    /* A Never track entry is blocked from the time in blocked_at (D36). With
       none it isn't, which is how everyone already on the list starts. */
    it("runs the exact checked-in Never track block migration at startup, and blocks no one already on the list", async () => {
      const { CRM_NEVER_TRACK_BLOCK_SQL } = await import(
        "@/lib/crm/never-track-block-schema-sql"
      );
      expect(CRM_NEVER_TRACK_BLOCK_SQL).toBe(
        readFileSync("supabase/migrations/20261115120000_crm_never_track_block.sql", "utf8"),
      );
      const { rows } = await admin.query(
        "SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'crm_never_track' AND column_name = 'blocked_at'",
      );
      expect(rows).toEqual([{ is_nullable: "YES", column_default: null }]);
    });

    /* A company whose website gave no name is asked of the AI. None has been
       asked when this ships, so each starts unasked. */
    it("runs the exact checked-in company name guess migration at startup, with no company asked about yet", async () => {
      const { CRM_COMPANY_NAME_GUESS_SQL } = await import(
        "@/lib/crm/company-name-guess-schema-sql"
      );
      expect(CRM_COMPANY_NAME_GUESS_SQL).toBe(
        readFileSync("supabase/migrations/20261118150000_crm_company_name_guess.sql", "utf8"),
      );
      const { rows } = await admin.query(
        "SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'crm_company_names' AND column_name IN ('asked_at','ask_tried_at') ORDER BY column_name",
      );
      expect(rows).toEqual([
        { column_name: "ask_tried_at", is_nullable: "YES", column_default: null },
        { column_name: "asked_at", is_nullable: "YES", column_default: null },
      ]);
    });

    it("runs the exact checked-in person links migration at startup", async () => {
      const { CRM_PERSON_LINKS_SQL } = await import("@/lib/crm/person-links-schema-sql");
      expect(CRM_PERSON_LINKS_SQL).toBe(
        readFileSync("supabase/migrations/20261119120000_crm_person_links.sql", "utf8"),
      );
    });

    it("runs no DDL and sets off no PostgREST reload on a later cold start", async () => {
      await coldStart();

      expect(await ddlSinceLastCheck()).toEqual([]);
      expect(await reloadsSinceLastCheck()).toEqual([]);
    });

    /* Seeding is data, not DDL: a key added to the code after the table exists
       must still reach it, or the Settings page never shows it. */
    it("still adds new settings keys to an existing settings table", async () => {
      await admin.query("DELETE FROM settings WHERE key = 'vertex_model'");

      await coldStart();

      const { rows } = await admin.query(
        "SELECT value FROM settings WHERE key = 'vertex_model'",
      );
      expect(rows).toEqual([{ value: "google/gemma-4-26b-a4b-it-maas" }]);
    });

    /* The Wave key is a secret from the first cold start, so the Settings page is
       only ever sent a masked copy of it. */
    it("seeds the Wave key as a secret and its business as a plain setting", async () => {
      await admin.query("DELETE FROM settings WHERE key LIKE 'wave_%'");

      await coldStart();

      const { rows } = await admin.query(
        "SELECT key, value, label, category, is_secret FROM settings WHERE key LIKE 'wave_%' ORDER BY key",
      );
      expect(rows).toEqual([
        {
          key: "wave_access_token",
          value: "",
          label: "Wave Full Access Token",
          category: "wave",
          is_secret: true,
        },
        {
          key: "wave_business_id",
          value: "",
          label: "Wave business ID (blank = your only business)",
          category: "wave",
          is_secret: false,
        },
      ]);
    });

    it("sends the browser only a masked Wave key and keeps the whole key for the server", async () => {
      const key = "fake-wave-key-for-this-test-4321";
      await saveSettings([{ key: "wave_access_token", value: key }]);

      const { forBrowser, onServer } = await readSettings("wave_access_token");

      const masked = forBrowser.wave?.find((row) => row.key === "wave_access_token");
      expect(masked?.is_secret).toBe(true);
      expect(masked?.value).toMatch(/^•+4321$/);
      expect(JSON.stringify(forBrowser)).not.toContain(key);
      expect(onServer).toBe(key);
    });

    it("makes a Wave key saved before it was seeded a secret, and leaves its value alone", async () => {
      const key = "fake-wave-key-saved-early-9876";
      // What a save through PUT /api/settings makes of a key nothing has seeded.
      await admin.query("DELETE FROM settings WHERE key = 'wave_access_token'");
      await admin.query("INSERT INTO settings (key, value) VALUES ('wave_access_token', $1)", [key]);

      await coldStart();

      const { rows } = await admin.query(
        "SELECT value, label, category, is_secret FROM settings WHERE key = 'wave_access_token'",
      );
      expect(rows).toEqual([
        { value: key, label: "Wave Full Access Token", category: "wave", is_secret: true },
      ]);
      const { forBrowser } = await readSettings("wave_access_token");
      expect(JSON.stringify(forBrowser)).not.toContain(key);
    });

    /* KITT's DeepInfra key is a secret from the first cold start, like Wave's. */
    it("seeds the DeepInfra voice key as a secret, and its voice and model as plain settings", async () => {
      await admin.query("DELETE FROM settings WHERE key LIKE 'deepinfra_%'");

      await coldStart();

      const { rows } = await admin.query(
        "SELECT key, value, label, category, is_secret FROM settings WHERE key LIKE 'deepinfra_%' ORDER BY key",
      );
      expect(rows).toEqual([
        {
          key: "deepinfra_api_key",
          value: "",
          label: "DeepInfra API Key (set with voice ID; takes over from Cartesia)",
          category: "ai",
          is_secret: true,
        },
        {
          key: "deepinfra_voice_id",
          value: "",
          label: "DeepInfra Voice ID (KITT's voice, made from the reference clip)",
          category: "ai",
          is_secret: false,
        },
        {
          key: "deepinfra_voice_model",
          value: "ResembleAI/chatterbox-turbo",
          label: "DeepInfra Voice Model",
          category: "ai",
          is_secret: false,
        },
      ]);
    });

    it("sends the browser only a masked DeepInfra key and keeps the whole key for the server", async () => {
      const key = "fake-deepinfra-key-for-this-test-8765";
      await saveSettings([{ key: "deepinfra_api_key", value: key }]);

      const { forBrowser, onServer } = await readSettings("deepinfra_api_key");

      const masked = forBrowser.ai?.find((row) => row.key === "deepinfra_api_key");
      expect(masked?.is_secret).toBe(true);
      expect(masked?.value).toMatch(/^•+8765$/);
      expect(JSON.stringify(forBrowser)).not.toContain(key);
      expect(onServer).toBe(key);
    });

    it("makes a DeepInfra key saved before it was seeded a secret, and leaves its value alone", async () => {
      const key = "fake-deepinfra-key-saved-early-2468";
      // What a save through PUT /api/settings makes of a key nothing has seeded.
      await admin.query("DELETE FROM settings WHERE key = 'deepinfra_api_key'");
      await admin.query("INSERT INTO settings (key, value) VALUES ('deepinfra_api_key', $1)", [key]);

      await coldStart();

      const { rows } = await admin.query(
        "SELECT value, label, category, is_secret FROM settings WHERE key = 'deepinfra_api_key'",
      );
      expect(rows).toEqual([
        {
          value: key,
          label: "DeepInfra API Key (set with voice ID; takes over from Cartesia)",
          category: "ai",
          is_secret: true,
        },
      ]);
      const { forBrowser } = await readSettings("deepinfra_api_key");
      expect(JSON.stringify(forBrowser)).not.toContain(key);
    });

    /* A cold start fills in what's missing; it must never undo a choice.
       Turning a switch off on the Settings page saves 'false'. */
    it("keeps Sidecar Voice Control off after the user turns it off", async () => {
      await saveSettings([{ key: "assistant_voice_control_enabled", value: "false" }]);

      await coldStart();

      const { rows } = await admin.query(
        "SELECT value FROM settings WHERE key = 'assistant_voice_control_enabled'",
      );
      expect(rows).toEqual([{ value: "false" }]);
    });

    it("brings an older schema up to date on the next cold start", async () => {
      // email_outbox and email_snoozes as db/init.sql made them, each holding
      // a row from before mail had an owner; plus two objects gone missing.
      await admin.query(`
        DROP TABLE email_outbox;
        CREATE TABLE email_outbox (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          to_address TEXT NOT NULL, cc TEXT, subject TEXT NOT NULL, body TEXT NOT NULL,
          html_body TEXT, thread_id TEXT, in_reply_to TEXT, references_header TEXT,
          mode TEXT NOT NULL DEFAULT 'new', status TEXT NOT NULL DEFAULT 'queued',
          send_at TIMESTAMPTZ NOT NULL, attempts INT NOT NULL DEFAULT 0, last_error TEXT,
          gmail_message_id TEXT, gmail_thread_id TEXT, sent_at TIMESTAMPTZ,
          cancelled_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX idx_email_outbox_status_send_at ON email_outbox(status, send_at);
        INSERT INTO email_outbox (to_address, subject, body, send_at)
          VALUES ('client@example.com', 'Contract', 'Text', now());
        DROP TABLE email_snoozes;
        CREATE TABLE email_snoozes (
          thread_id TEXT PRIMARY KEY, message_id TEXT NOT NULL, subject TEXT NOT NULL,
          snooze_until TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        INSERT INTO email_snoozes (thread_id, message_id, subject, snooze_until)
          VALUES ('thread-1', 'message-1', 'Contract', now() + interval '1 day');
        DROP TRIGGER set_email_templates_updated_at ON email_templates;
        DROP INDEX holds_source_message_id_unique;
      `);
      await ddlSinceLastCheck();

      await coldStart();

      const objects = await catalog();
      expect(objects.columns).toEqual(
        expect.arrayContaining([
          "email_outbox.attachments_json",
          "email_outbox.next_retry_at",
          "email_outbox.user_id",
          "email_outbox.bcc",
          "email_snoozes.user_id",
        ]),
      );
      expect(objects.indexes).toEqual(
        expect.arrayContaining([
          "idx_email_outbox_user_status",
          "idx_email_outbox_status_next_retry",
          "idx_email_outbox_created_at",
          "email_snoozes_user_thread_key",
          "idx_email_snoozes_until",
          "holds_source_message_id_unique",
        ]),
      );
      expect(objects.indexes).not.toContain("email_snoozes_pkey");
      expect(objects.triggers).toContain("email_templates.set_email_templates_updated_at");
      const owners = await admin.query(`
        SELECT (SELECT user_id FROM email_outbox) AS outbox,
               (SELECT user_id FROM email_snoozes) AS snooze
      `);
      expect(owners.rows).toEqual([{ outbox: OWNER, snooze: OWNER }]);

      await ddlSinceLastCheck();
      await reloadsSinceLastCheck();
      await coldStart();

      expect(await ddlSinceLastCheck()).toEqual([]);
      expect(await reloadsSinceLastCheck()).toEqual([]);
    });
  },
);
