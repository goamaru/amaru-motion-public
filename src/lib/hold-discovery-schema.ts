import { query } from "./db";
import { schemaSetup } from "./schema-setup";

/**
 * Columns that tie an automatically discovered hold to the sent email it came
 * from. The partial unique index keeps repeated scans from duplicating holds.
 */
export const ensureHoldDiscoveryColumns = schemaSetup(
  {
    relations: ["holds_source_message_id_unique"],
    columns: { holds: ["source_message_id", "source_thread_id", "source_subject"] },
  },
  async () => {
    await query(`
      ALTER TABLE holds
        ADD COLUMN IF NOT EXISTS source_message_id TEXT,
        ADD COLUMN IF NOT EXISTS source_thread_id TEXT,
        ADD COLUMN IF NOT EXISTS source_subject TEXT
    `);
    await query(`
      CREATE UNIQUE INDEX IF NOT EXISTS holds_source_message_id_unique
        ON holds (source_message_id)
        WHERE source_message_id IS NOT NULL
    `);
  }
);
