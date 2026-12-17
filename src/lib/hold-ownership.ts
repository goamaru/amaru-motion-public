import { query } from "@/lib/db";
import { schemaSetup } from "@/lib/schema-setup";

/**
 * Give every hold an explicit owner before any background Calendar work runs.
 *
 * Request-time Calendar calls can resolve the signed-in user from the session,
 * but cron jobs have no session. Older hold rows did not record an owner, so
 * the expiry worker could find them but Google Calendar correctly refused to
 * guess which account to use. Legacy rows are claimed only when the database
 * has exactly one user; a multi-user database fails closed instead.
 */
export const ensureHoldOwnership = schemaSetup(
  {
    relations: ["idx_holds_user_status"],
    columns: { holds: ["user_id"] },
  },
  async () => {
    await query(`
      ALTER TABLE holds
      ADD COLUMN IF NOT EXISTS user_id TEXT
    `);

    await query(`
      UPDATE holds
      SET user_id = (SELECT id::text FROM users LIMIT 1)
      WHERE user_id IS NULL
        AND (SELECT COUNT(*) FROM users) = 1
    `);

    await query(`
      CREATE INDEX IF NOT EXISTS idx_holds_user_status
        ON holds(user_id, status, expires_at)
    `);
  }
);

export interface PendingHoldOwners {
  ownerIds: string[];
  unowned: number;
}

/** Owners the sessionless expiry worker may safely impersonate. */
export async function listPendingHoldOwners(): Promise<PendingHoldOwners> {
  await ensureHoldOwnership();
  const rows = await query<{ user_id: string | null; count: number | string }>(`
    SELECT user_id, COUNT(*)::int AS count
    FROM holds
    WHERE status = 'pending'
    GROUP BY user_id
  `);

  return {
    ownerIds: rows
      .map((row) => row.user_id?.trim() ?? "")
      .filter(Boolean),
    unowned: rows
      .filter((row) => !row.user_id?.trim())
      .reduce((sum, row) => sum + Number(row.count), 0),
  };
}
