import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { withCrmTransaction } from "./transaction";
import { CrmLeaseLostError } from "./sync";
import type { SyncState } from "../sync/contracts";
import type { SyncRunReport } from "../sync-health";
export async function lockLease(
  c: PoolClient,
  u: string,
  owner: string,
  revision?: number,
) {
  const row = await c.query<SyncState>(
    `SELECT * FROM crm_sync_state WHERE user_id=$1 AND lock_owner=$2 AND lock_until>clock_timestamp() ${revision === undefined ? "" : "AND revision=$3"} FOR UPDATE`,
    revision === undefined ? [u, owner] : [u, owner, revision],
  );
  if (!row.rowCount) throw new CrmLeaseLostError();
  return row.rows[0];
}
export async function syncState() {
  return withCrmTransaction(
    async (c, u) =>
      (
        await c.query<SyncState>(
          "SELECT * FROM crm_sync_state WHERE user_id=$1",
          [u],
        )
      ).rows[0],
  );
}
export async function beginGmailRecovery(
  owner: string,
  historyId: string,
  months: number,
) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    const generation = randomUUID();
    await c.query(
      `UPDATE crm_sync_state SET gmail_history_id=NULL,gmail_history_page_token=NULL,gmail_recovery_history_id=$3,backfill_status='running',backfill_page_token=NULL,backfill_after=(current_date-make_interval(months=>$4))::date,backfill_before=current_date+1,gmail_reconcile_generation=$5,revision=revision+1 WHERE user_id=$1 AND lock_owner=$2`,
      [u, owner, historyId, months, generation],
    );
    // Re-fetch every tracked source as well as the window, so deletions and old label changes reconcile.
    await c.query(
      `INSERT INTO crm_sync_work(user_id,source,external_id,source_version) SELECT user_id,'gmail',external_id,$2 FROM crm_messages WHERE user_id=$1 AND source_thread_id IS NOT NULL ON CONFLICT DO NOTHING`,
      [u, `reconcile:${generation}`],
    );
  });
}
export async function commitBackfill(
  owner: string,
  revision: number,
  ids: string[],
  pageToken: string | null,
) {
  return withSourceLease(owner, async (c, u) => {
    const state = await lockLease(c, u, owner, revision);
    await c.query(
      `INSERT INTO crm_sync_work(user_id,source,external_id,source_version) SELECT $1,'gmail',id,$3 FROM unnest($2::text[]) AS id ON CONFLICT DO NOTHING`,
      [u, ids, `backfill:${state.gmail_recovery_history_id}`],
    );
    await c.query(
      `UPDATE crm_sync_state SET backfill_page_token=$3,backfill_status=CASE WHEN $3::text IS NULL THEN 'done' ELSE 'running' END,gmail_history_id=CASE WHEN $3::text IS NULL THEN gmail_recovery_history_id ELSE gmail_history_id END,revision=revision+1 WHERE user_id=$1 AND lock_owner=$2`,
      [u, owner, pageToken],
    );
  });
}
export async function beginCalendarRecovery(owner: string, months: number) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    const generation = randomUUID();
    await c.query(
      `UPDATE crm_sync_state SET calendar_sync_token=NULL,calendar_page_token=NULL,calendar_full_sync=true,calendar_sync_generation=$3,calendar_window_after=now()-make_interval(months=>$4),calendar_window_before=now()+interval '90 days',revision=revision+1 WHERE user_id=$1 AND lock_owner=$2`,
      [u, owner, generation, months],
    );
  });
}
/** Meetings last filed before this are filed again at the next re-read of
 * the calendar, unchanged or not. Move it on whenever the rules for filing a
 * meeting change, so the new rules reach meetings filed before. */
const MEETINGS_FILED_SINCE = "2026-10-27T00:00:00Z";
/** Meetings in a re-read of the window that stay as filed, seen in this
 * generation so it doesn't retire them: the event is as it was when filed,
 * and filing it again couldn't change anything. Either it isn't a meeting the
 * CRM follows up on, or everyone on it is already linked to a saved person
 * Motion tracks, and no deal is in play for any of them. */
const KEEP_AS_FILED = `UPDATE crm_meetings m SET sync_generation=$3::uuid FROM jsonb_to_recordset($2::jsonb) AS x(id text,version text,status text) WHERE m.user_id=$1 AND m.google_event_id=x.id AND m.source_version=x.version AND m.status=x.status AND m.updated_at>=$4::timestamptz AND (NOT m.eligible OR (m.deal_id IS NULL
 AND NOT EXISTS(SELECT 1 FROM unnest(m.attendee_emails) a(email) WHERE NOT EXISTS(SELECT 1 FROM crm_meeting_people mp JOIN crm_people p ON p.user_id=mp.user_id AND p.id=mp.person_id JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' AND i.value=a.email WHERE mp.user_id=m.user_id AND mp.meeting_id=m.id AND p.archived_at IS NULL AND p.hidden_reason IS DISTINCT FROM 'never_track'))
 AND NOT EXISTS(SELECT 1 FROM crm_meeting_people mp JOIN crm_people p ON p.user_id=mp.user_id AND p.id=mp.person_id JOIN crm_deals d ON d.user_id=p.user_id AND d.archived_at IS NULL AND (d.company_id=p.company_id OR EXISTS(SELECT 1 FROM crm_deal_people dp WHERE dp.user_id=d.user_id AND dp.deal_id=d.id AND dp.person_id=p.id)) WHERE mp.user_id=m.user_id AND mp.meeting_id=m.id)))
 RETURNING m.google_event_id`;
/** Queues a page of calendar events to be read from Google and filed, and
 * returns how many it queued. A re-read of the whole window (daily, or after
 * Google drops the sync token) leaves out the events it keeps as filed. */
export async function commitCalendarPage(
  owner: string,
  revision: number,
  items: Array<{ id: string; version: string; status: string }>,
  pageToken: string | null,
  cursor: string | null,
) {
  return withSourceLease(owner, async (c, u) => {
    const state = await lockLease(c, u, owner, revision);
    if (!pageToken && !cursor)
      throw new Error("Calendar final page is missing its sync token");
    const kept = new Set(
      state.calendar_full_sync && items.length
        ? (
            await c.query<{ google_event_id: string }>(KEEP_AS_FILED, [
              u,
              JSON.stringify(items),
              state.calendar_sync_generation,
              MEETINGS_FILED_SINCE,
            ])
          ).rows.map((row) => row.google_event_id)
        : [],
    );
    const work = items
      .filter((x) => !kept.has(x.id))
      .map((x) => ({
        id: x.id,
        version: `${state.calendar_full_sync ? state.calendar_sync_generation : "delta"}|${x.version}`,
      }));
    await c.query(
      `INSERT INTO crm_sync_work(user_id,source,external_id,source_version) SELECT $1,'calendar',x.id,x.version FROM jsonb_to_recordset($2::jsonb) AS x(id text,version text) ON CONFLICT DO NOTHING`,
      [u, JSON.stringify(work)],
    );
    if (!pageToken && state.calendar_full_sync)
      await c.query(
        "INSERT INTO crm_sync_work(user_id,source,external_id,source_version) VALUES($1,'calendar','__reconcile__',$2) ON CONFLICT DO NOTHING",
        [u, state.calendar_sync_generation],
      );
    await c.query(
      `UPDATE crm_sync_state SET calendar_page_token=$3,calendar_sync_token=CASE WHEN $3::text IS NULL THEN $4 ELSE calendar_sync_token END,calendar_full_sync=CASE WHEN $3::text IS NULL THEN false ELSE calendar_full_sync END,calendar_window_refreshed_at=CASE WHEN $3::text IS NULL AND calendar_full_sync THEN now() ELSE calendar_window_refreshed_at END,calendar_last_sync_at=CASE WHEN $3::text IS NULL THEN now() ELSE calendar_last_sync_at END,revision=revision+1 WHERE user_id=$1 AND lock_owner=$2`,
      [u, owner, pageToken, cursor],
    );
    return work.length;
  });
}
export interface SourceWork {
  id: string;
  source: "gmail" | "calendar";
  external_id: string;
  source_version: string;
  attempts: number;
}
/** Work waiting for the given sources: one that is down for this run (Gmail
 * paused, say) leaves its items queued without holding up the other's. */
export async function pendingSourceWork(
  owner: string,
  limit = 20,
  sources: Array<SourceWork["source"]> = ["gmail", "calendar"],
) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    // New mail first: an import, the re-check of every stored message that
    // starts one, and a re-read of the whole calendar window would otherwise
    // hold it back for hours. A calendar event that changed ("delta|") is
    // new too.
    return (
      await c.query<SourceWork>(
        `SELECT * FROM crm_sync_work WHERE user_id=$1 AND status IN ('pending','retry') AND next_attempt_at<=now() AND source=ANY($3::text[]) ORDER BY (source_version LIKE 'backfill:%' OR source_version LIKE 'reconcile:%' OR (source='calendar' AND source_version NOT LIKE 'delta|%')) ASC,created_at,id LIMIT $2`,
        [u, limit, sources],
      )
    ).rows;
  });
}
export async function sourceWorkFailed(
  owner: string,
  work: SourceWork,
  code: string,
) {
  return withSourceLease(owner, async (c, u) => {
    await lockLease(c, u, owner);
    await c.query(
      `UPDATE crm_sync_work SET attempts=attempts+1,status=CASE WHEN attempts>=4 THEN 'review' ELSE 'retry' END,next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,attempts)::int)),last_error_code=$3,updated_at=now() WHERE user_id=$1 AND id=$2`,
      [u, work.id, code.slice(0, 100)],
    );
    if (work.attempts >= 4)
      await c.query(
        `INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'source_parse',$2,$3::jsonb) ON CONFLICT DO NOTHING`,
        [
          u,
          work.id,
          JSON.stringify({
            source: work.source,
            external_id: work.external_id,
            code: code.slice(0, 100),
          }),
        ],
      );
  });
}
/** A run's report, and its main trouble as last_error (null when every step
 * it reached worked). Sync stays on whatever happened: a run after a Google
 * sign-out, say, tries again, and the first one after Google is reconnected
 * works. */
export async function saveSyncReport(
  owner: string,
  report: SyncRunReport,
  lastError: string | null,
) {
  return withSourceLease(owner, async (c, u) => {
    await c.query(
      "UPDATE crm_sync_state SET last_run_report=$3::jsonb,last_run_at=now(),last_error=$4,last_error_at=CASE WHEN $4::text IS NULL THEN last_error_at ELSE now() END WHERE user_id=$1 AND lock_owner=$2",
      [u, owner, JSON.stringify(report), lastError?.slice(0, 100) ?? null],
    );
  });
}

/** Check expiry again before commit, even when a page's writes take time. */
export async function withSourceLease<T>(
  owner: string,
  work: (c: PoolClient, u: string) => Promise<T>,
): Promise<T> {
  return withCrmTransaction(async (c, u) => {
    await lockLease(c, u, owner);
    const result = await work(c, u);
    await lockLease(c, u, owner);
    return result;
  });
}
