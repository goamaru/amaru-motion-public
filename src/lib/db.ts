import { Pool } from "pg";

// Serverless runs many short-lived instances, each with its own pool, against
// a shared Postgres connection cap. A large per-instance pool exhausts it under
// modest concurrency, so keep this small and let the platform pooler (Supabase
// Supavisor, port 6543) do the multiplexing. Long-lived hosts can raise it via
// DATABASE_POOL_MAX.
const POOL_MAX = Number(process.env.DATABASE_POOL_MAX ?? "2");

/**
 * Resolve the Postgres connection string.
 *
 * DATABASE_URL is the canonical name — used here, by
 * scripts/install-openclaw-local.mjs, and by Vercel (Production + Preview).
 * A local .env.local may still supply the same string under the legacy name
 * MOTION_DB_URL; without this fallback nothing reads it, so pg drops to its
 * localhost:5432 default and every DB-backed path fails with ECONNREFUSED.
 * DATABASE_URL wins when both are present, so production is never affected.
 */
export function resolveDatabaseUrl(
  env: Record<string, string | undefined> = process.env
): string | undefined {
  return env.DATABASE_URL || env.MOTION_DB_URL || undefined;
}

const pool = new Pool({
  connectionString: resolveDatabaseUrl(),
  max: Number.isFinite(POOL_MAX) && POOL_MAX > 0 ? POOL_MAX : 2,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on("error", (err) => {
  console.error("[db] Unexpected pool error:", err.message);
});

function hasErrorCode(error: unknown, codes: string[]): boolean {
  if (!error || typeof error !== "object") return false;

  const maybeError = error as { code?: unknown; errors?: unknown[] };
  if (typeof maybeError.code === "string" && codes.includes(maybeError.code)) {
    return true;
  }

  return Array.isArray(maybeError.errors)
    ? maybeError.errors.some((nested) => hasErrorCode(nested, codes))
    : false;
}

export function isDatabaseUnavailableError(error: unknown): boolean {
  return hasErrorCode(error, ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT"]);
}

export function getDatabaseErrorMessage(error: unknown): string {
  if (isDatabaseUnavailableError(error)) {
    return "Database is not running. Start the local Postgres service on port 5434 and refresh.";
  }

  return error instanceof Error ? error.message : "Database request failed";
}

export async function query<T>(text: string, params?: unknown[]): Promise<T[]> {
  const start = Date.now();
  const result = await pool.query(text, params);
  const duration = Date.now() - start;

  if (duration > 1000) {
    console.warn(`[db] Slow query (${duration}ms):`, text.slice(0, 100));
  }

  return result.rows as T[];
}

export async function queryOne<T>(
  text: string,
  params?: unknown[]
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

export { pool };
