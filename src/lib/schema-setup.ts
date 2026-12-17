import { query } from "./db";

/**
 * What a module's startup DDL creates. Names resolve through search_path,
 * exactly as the DDL's own unqualified names do.
 */
export interface SchemaObjects {
  /** Tables and indexes, e.g. "email_outbox" or "idx_email_outbox_created_at". */
  relations?: readonly string[];
  /** Columns added by ALTER TABLE … ADD COLUMN, by table. */
  columns?: Readonly<Record<string, readonly string[]>>;
  /** Triggers, by table. */
  triggers?: Readonly<Record<string, readonly string[]>>;
  /** Functions, as signatures, e.g. "update_updated_at()". */
  functions?: readonly string[];
}

// One read-only catalog query: no DDL, and no locks on the tables it checks.
const CURRENT_SQL = `
  SELECT NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements_text($1::jsonb -> 'relations') AS r(name)
           WHERE to_regclass(r.name) IS NULL)
     AND NOT EXISTS (
           SELECT 1 FROM jsonb_each($1::jsonb -> 'columns') AS t(rel, names),
                         jsonb_array_elements_text(t.names) AS c(name)
           WHERE NOT EXISTS (
             SELECT 1 FROM pg_attribute
             WHERE attrelid = to_regclass(t.rel) AND attname = c.name
               AND attnum > 0 AND NOT attisdropped))
     AND NOT EXISTS (
           SELECT 1 FROM jsonb_each($1::jsonb -> 'triggers') AS t(rel, names),
                         jsonb_array_elements_text(t.names) AS g(name)
           WHERE NOT EXISTS (
             SELECT 1 FROM pg_trigger
             WHERE tgrelid = to_regclass(t.rel) AND tgname = g.name))
     AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements_text($1::jsonb -> 'functions') AS f(signature)
           WHERE to_regprocedure(f.signature) IS NULL) AS current`;

/**
 * Run a module's startup DDL only when its schema isn't current.
 *
 * Supabase's pgrst_ddl_watch event trigger makes PostgREST reload its whole
 * schema cache after every ALTER TABLE, even a no-op ADD COLUMN IF NOT EXISTS,
 * and after CREATE OR REPLACE FUNCTION and CREATE TRIGGER. Each reload costs
 * the database about half a second of CPU, and every serverless cold start
 * used to set off several. Now a cold start against a current schema runs one
 * catalog read instead. The setup runs only when something it creates is
 * missing, at most once per instance, and again on the next call if it fails.
 *
 * Only existence is checked, so changing an existing object's definition still
 * needs a migration of its own, as it did with IF NOT EXISTS.
 */
export function schemaSetup(
  objects: SchemaObjects,
  setup: () => Promise<void>,
): () => Promise<void> {
  let ready: Promise<void> | undefined;
  return () =>
    (ready ??= (async () => {
      const [row] = await query<{ current: boolean }>(CURRENT_SQL, [
        JSON.stringify(objects),
      ]);
      if (!row?.current) await setup();
    })().catch((error) => {
      ready = undefined;
      throw error;
    }));
}
