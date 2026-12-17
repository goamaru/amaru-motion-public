import { CRM_GMAIL_COOLDOWN_SQL } from "./quota-schema-sql";
import { CRM_FOLLOWUP_EVIDENCE_SQL } from "./followup-schema-sql";
import { CRM_USER_REPLY_SQL } from "./reply-schema-sql";
import { CRM_DRAFTS_HOURLY_SQL } from "./drafts-schema-sql";
import { CRM_ONGOING_DEALS_SQL } from "./billing-schema-sql";
import { CRM_PERSON_DEALS_SQL } from "./person-deals-schema-sql";
import { CRM_DEAL_REMOVED_PEOPLE_SQL } from "./deal-removed-people-schema-sql";
import { CRM_SYNC_HEALTH_SQL } from "./sync-health-schema-sql";
import { CRM_WORK_REVIEW_SQL } from "./work-review-schema-sql";
import { CRM_COMPANY_NAMES_SQL } from "./company-names-schema-sql";
import { CRM_FROZEN_BOXES_SQL } from "./frozen-boxes-schema-sql";
import { CRM_PITCH_MARK_SQL } from "./pitch-schema-sql";
import { CRM_NEVER_TRACK_BLOCK_SQL } from "./never-track-block-schema-sql";
import { CRM_COMPANY_NAME_GUESS_SQL } from "./company-name-guess-schema-sql";
import { CRM_PERSON_LINKS_SQL } from "./person-links-schema-sql";
import { pool } from "@/lib/db";
import { CRM_WORKSPACE_SQL } from "./workspace-schema-sql";
import { CRM_RECORDS_SCHEMA_SQL } from "./schema-sql";

let migration: Promise<void> | undefined;

/** Lazy and atomic; importing the CRM foundation never changes the database. */
export function ensureCrmTables(): Promise<void> {
  if (!migration)
    migration = migrate().catch((error) => {
      migration = undefined;
      throw error;
    });
  return migration;
}

async function migrate(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '30s'");
    // Serialize DDL across serverless instances; CREATE IF NOT EXISTS alone races.
    await client.query("SELECT pg_advisory_xact_lock(176812, 1)");
    const ready = await client.query(
      "SELECT to_regclass('public.crm_templates') AS complete",
    );
    if (!ready.rows[0]?.complete) {
      await client.query(CRM_RECORDS_SCHEMA_SQL);
      await client.query(CRM_WORKSPACE_SQL);
    }
    const cooldownReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_test_runs' AND column_name='retry_after'",
    );
    if (!cooldownReady.rowCount) await client.query(CRM_GMAIL_COOLDOWN_SQL);
    const followupReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_conversations' AND column_name='followup_needed'",
    );
    if (!followupReady.rowCount) await client.query(CRM_FOLLOWUP_EVIDENCE_SQL);
    const repliesReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_conversations' AND column_name='replied_elsewhere_at'",
    );
    if (!repliesReady.rowCount) await client.query(CRM_USER_REPLY_SQL);
    const draftsReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_sync_state' AND column_name='drafts_refreshed_at'",
    );
    if (!draftsReady.rowCount) await client.query(CRM_DRAFTS_HOURLY_SQL);
    const pricingReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_deals' AND column_name='pricing'",
    );
    if (!pricingReady.rowCount) await client.query(CRM_ONGOING_DEALS_SQL);
    // Asked of the catalog first: the ALTER, even when it would change nothing,
    // makes Supabase reload its API.
    const companyRequired = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_deals' AND column_name='company_id' AND is_nullable='NO'",
    );
    if (companyRequired.rowCount) await client.query(CRM_PERSON_DEALS_SQL);
    const removalsReady = await client.query(
      "SELECT to_regclass('public.crm_deal_removed_people') AS ready",
    );
    if (!removalsReady.rows[0]?.ready)
      await client.query(CRM_DEAL_REMOVED_PEOPLE_SQL);
    const healthReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_sync_state' AND column_name='last_run_report'",
    );
    if (!healthReady.rowCount) await client.query(CRM_SYNC_HEALTH_SQL);
    const parkedReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_sync_work' AND column_name='review_ids'",
    );
    if (!parkedReady.rowCount) await client.query(CRM_WORK_REVIEW_SQL);
    const namesReady = await client.query(
      "SELECT to_regclass('public.crm_company_names') AS ready",
    );
    if (!namesReady.rows[0]?.ready) await client.query(CRM_COMPANY_NAMES_SQL);
    const frozenReady = await client.query(
      "SELECT to_regclass('public.crm_kept_names') AS ready",
    );
    if (!frozenReady.rows[0]?.ready) await client.query(CRM_FROZEN_BOXES_SQL);
    const pitchReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_conversations' AND column_name='pitch'",
    );
    if (!pitchReady.rowCount) await client.query(CRM_PITCH_MARK_SQL);
    const blockReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_never_track' AND column_name='blocked_at'",
    );
    if (!blockReady.rowCount) await client.query(CRM_NEVER_TRACK_BLOCK_SQL);
    const guessReady = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_company_names' AND column_name='asked_at'",
    );
    if (!guessReady.rowCount) await client.query(CRM_COMPANY_NAME_GUESS_SQL);
    const linksReady = await client.query(
      "SELECT to_regclass('public.crm_person_links') AS ready",
    );
    if (!linksReady.rows[0]?.ready) await client.query(CRM_PERSON_LINKS_SQL);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
