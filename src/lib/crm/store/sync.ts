import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withCrmTransaction } from "./transaction";

/** Six minutes exceeds the planned 300-second worker hard deadline. */
export const CRM_LEASE_SECONDS = 360;
export class CrmLeaseLostError extends Error {
  constructor() {
    super("CRM sync lease expired or changed owner.");
  }
}

export async function getCrmSettings() {
  return withCrmTransaction(async (client, userId) => {
    await client.query(
      "INSERT INTO public.crm_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
      [userId],
    );
    const result = await client.query<{
      sync_enabled: boolean;
      test_drive_done_at: Date | null;
      ai_model: string;
    }>(
      "SELECT sync_enabled, test_drive_done_at, ai_model FROM public.crm_settings WHERE user_id = $1",
      [userId],
    );
    return result.rows[0];
  });
}

/** No public enable method until the reviewed test drive and explicit sync UI ship. */
export async function claimSyncLease(): Promise<{
  owner: string;
  revision: number;
} | null> {
  return withCrmTransaction(async (client, userId) => {
    await client.query(
      "INSERT INTO public.crm_sync_state (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
      [userId],
    );
    const owner = randomUUID();
    const result = await client.query<{ revision: number }>(
      `UPDATE public.crm_sync_state SET lock_owner = $2,
      lock_until = clock_timestamp() + make_interval(secs => $3), last_run_at=now(), updated_at = now()
      WHERE user_id = $1 AND (lock_until IS NULL OR lock_until <= clock_timestamp())
      AND EXISTS (SELECT 1 FROM public.crm_settings WHERE user_id = $1 AND sync_enabled
        AND test_drive_done_at IS NOT NULL) RETURNING revision`,
      [userId, owner, CRM_LEASE_SECONDS],
    );
    return result.rowCount
      ? { owner, revision: result.rows[0].revision }
      : null;
  });
}

const token = z.string().min(1).max(8192).nullable();
const pageSchema = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("gmail"),
    cursor: token,
    pageToken: token,
    expectedRevision: z.int().nonnegative(),
  }),
  z.strictObject({
    source: z.literal("calendar"),
    cursor: token,
    pageToken: token,
    expectedRevision: z.int().nonnegative(),
  }),
]);
const workSchema = z
  .array(
    z.strictObject({
      externalId: z.string().min(1).max(1024),
      version: z.string().min(1).max(1024),
    }),
  )
  .max(1000);

/** Persist one source page and its checkpoint in the same transaction.
 * Intermediate pages keep the committed cursor unchanged. The source worker must
 * supply a final cursor only after all pages have been durably queued.
 */
export async function commitSourcePage(
  owner: string,
  input: z.input<typeof pageSchema>,
  items: z.input<typeof workSchema>,
): Promise<number> {
  z.uuid().parse(owner);
  const page = pageSchema.parse(input);
  const work = workSchema.parse(items);
  if (page.pageToken !== null && page.cursor !== null)
    throw new Error("Intermediate pages cannot advance the committed cursor.");
  if (page.pageToken === null && page.cursor === null)
    throw new Error("A completed source pass requires a cursor.");
  return withCrmTransaction(async (client, userId) => {
    const lease = await client.query(
      `SELECT user_id FROM public.crm_sync_state WHERE user_id = $1
      AND lock_owner = $2 AND lock_until > clock_timestamp() AND revision = $3 FOR UPDATE`,
      [userId, owner, page.expectedRevision],
    );
    if (!lease.rowCount) throw new CrmLeaseLostError();
    // IDs/versions only: raw Gmail bodies cannot enter the queue contract.
    await client.query(
      `INSERT INTO public.crm_sync_work (user_id, source, external_id, source_version)
      SELECT $1, $2, item."externalId", item.version FROM jsonb_to_recordset($3::jsonb)
      AS item("externalId" text, version text) ON CONFLICT (user_id, source, external_id, source_version) DO NOTHING`,
      [userId, page.source, JSON.stringify(work)],
    );
    const cursorColumn =
      page.source === "gmail" ? "gmail_history_id" : "calendar_sync_token";
    const pageColumn =
      page.source === "gmail"
        ? "gmail_history_page_token"
        : "calendar_page_token";
    const syncColumn =
      page.source === "gmail" ? "gmail_last_sync_at" : "calendar_last_sync_at";
    const updated = await client.query<{ revision: number }>(
      `UPDATE public.crm_sync_state SET
      ${cursorColumn} = COALESCE($3, ${cursorColumn}), ${pageColumn} = $4,
      ${syncColumn} = CASE WHEN $3::text IS NULL THEN ${syncColumn} ELSE now() END,
      revision = revision + 1, updated_at = now()
      WHERE user_id = $1 AND lock_owner = $2 AND lock_until > clock_timestamp() RETURNING revision`,
      [userId, owner, page.cursor, page.pageToken],
    );
    if (!updated.rowCount) throw new CrmLeaseLostError();
    return updated.rows[0].revision;
  });
}

export async function releaseSyncLease(owner: string): Promise<boolean> {
  z.uuid().parse(owner);
  return withCrmTransaction(async (client, userId) => {
    const result = await client.query(
      `UPDATE public.crm_sync_state SET lock_owner = NULL, lock_until = NULL,
      updated_at = now() WHERE user_id = $1 AND lock_owner = $2 AND lock_until > clock_timestamp()`,
      [userId, owner],
    );
    return result.rowCount === 1;
  });
}
