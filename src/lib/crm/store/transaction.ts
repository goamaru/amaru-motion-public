import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import { pool } from "@/lib/db";
import { requireActingUserId } from "@/lib/acting-user";
import { ensureCrmTables } from "@/lib/crm/schema";

const activeTransaction = new AsyncLocalStorage<{
  client: PoolClient;
  userId: string;
  readOnly: boolean;
}>();

async function crmOwner(): Promise<string> {
  const userId = await requireActingUserId();
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(userId)) {
    throw new Error("CRM requires a valid signed-in owner.");
  }
  return userId;
}

async function runScoped<T>(
  userId: string,
  readOnly: boolean,
  work: (client: PoolClient, userId: string) => Promise<T>,
): Promise<T> {
  await ensureCrmTables();
  const client = await pool.connect();
  // DATE has no time zone. Keep calendar days as YYYY-MM-DD within CRM so
  // comparisons, Gmail boundaries and date inputs cannot depend on server TZ.
  // Restore the pool client's parser before other Motion features reuse it.
  const dateParser = client.getTypeParser(1082, "text");
  client.setTypeParser(1082, "text", (value) => value);
  try {
    if (readOnly) {
      // One consistent snapshot; read-only repeatable read never aborts.
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    } else {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
    }
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SELECT set_config('motion.crm_user_id', $1, true)", [
      userId,
    ]);
    // Serialize short database-only sections for one owner. Network/model work stays
    // outside this boundary; nested mutations share one atomic transaction.
    // Reads take no lock: a queue of screen loads behind one writer timed out.
    if (!readOnly)
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`crm:owner:${userId}`],
      );
    const result = await activeTransaction.run(
      { client, userId, readOnly },
      () => work(client, userId),
    );
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.setTypeParser(1082, "text", dateParser);
    client.release();
  }
}

/** Owner comes from the session/background principal, never a model/request field. */
export async function withCrmTransaction<T>(
  work: (client: PoolClient, userId: string) => Promise<T>,
): Promise<T> {
  const userId = await crmOwner();
  const active = activeTransaction.getStore();
  if (active) {
    if (active.userId !== userId)
      throw new Error("CRM transaction owner changed.");
    if (active.readOnly)
      throw new Error("CRM write inside a read-only snapshot.");
    return work(active.client, userId);
  }
  return runScoped(userId, false, work);
}

/**
 * Read-only CRM work: a consistent snapshot without the owner's write lock, so
 * screens keep loading while sync or another tab writes. Inside an open
 * transaction it shares that transaction and sees its uncommitted changes.
 */
export async function withCrmRead<T>(
  work: (client: PoolClient, userId: string) => Promise<T>,
): Promise<T> {
  const userId = await crmOwner();
  const active = activeTransaction.getStore();
  if (active) {
    if (active.userId !== userId)
      throw new Error("CRM transaction owner changed.");
    return work(active.client, userId);
  }
  return runScoped(userId, true, work);
}
