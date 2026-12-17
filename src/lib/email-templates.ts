import type { HubSpotContact } from "./hubspot";

/* ─── Variable substitution ──────────────────────────── */

/**
 * Supported template variables. Adding a variable here makes it resolvable
 * from the HubSpot contact record via the mapping in CONTACT_FIELD_MAP.
 */
export const SUPPORTED_VARIABLES = [
  "first_name",
  "last_name",
  "company",
  "job_title",
  "email",
] as const;

export type SupportedVariable = (typeof SUPPORTED_VARIABLES)[number];

const SUPPORTED_VARIABLE_SET: ReadonlySet<string> = new Set(SUPPORTED_VARIABLES);

/**
 * Map from template-variable name to the HubSpotContact property
 * it resolves to.
 */
const CONTACT_FIELD_MAP: Record<SupportedVariable, keyof HubSpotContact> = {
  first_name: "firstName",
  last_name: "lastName",
  company: "company",
  job_title: "jobTitle",
  email: "email",
};

/**
 * Placeholder pattern: `{{variable}}` with optional surrounding whitespace.
 * Lowercase + underscore only — `{{First_Name}}` does NOT match and passes
 * through unchanged (not treated as a placeholder).
 */
const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;

export interface SubstitutionResult {
  rendered: string;
  resolvedVars: Partial<Record<SupportedVariable, string>>;
  missingVars: string[]; // deduped, includes unsupported names too
}

/**
 * Substitute `{{variable}}` placeholders in `text` using values from `contact`.
 *
 * - A placeholder is RESOLVED when its name is in SUPPORTED_VARIABLES AND the
 *   mapped contact field is a non-empty string (after trim).
 * - Otherwise the placeholder is left LITERAL and the name is added to
 *   missingVars (deduped). This includes:
 *     - supported names with missing/empty HubSpot data
 *     - unsupported names (e.g., `{{favorite_color}}`)
 *
 * `{{First_Name}}` (uppercase) is NOT matched by the regex — it passes
 * through untouched and does NOT appear in missingVars.
 */
export function substituteVariables(
  text: string,
  contact: HubSpotContact | null
): SubstitutionResult {
  const resolvedVars: Partial<Record<SupportedVariable, string>> = {};
  const missing = new Set<string>();

  const rendered = text.replace(PLACEHOLDER_RE, (match, name: string) => {
    if (!SUPPORTED_VARIABLE_SET.has(name)) {
      missing.add(name);
      return match;
    }

    const supportedName = name as SupportedVariable;
    const field = CONTACT_FIELD_MAP[supportedName];
    const value = contact?.[field];

    if (typeof value === "string" && value.trim().length > 0) {
      resolvedVars[supportedName] = value;
      return value;
    }

    missing.add(name);
    return match;
  });

  return {
    rendered,
    resolvedVars,
    missingVars: [...missing],
  };
}

/* ─── CRUD helpers ───────────────────────────────────── */

import { query, queryOne } from "./db";
import { schemaSetup } from "./schema-setup";

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  created_at: string;
  updated_at: string;
}

const MAX_NAME_LEN = 100;
const MAX_SUBJECT_LEN = 500;
const MAX_BODY_LEN = 100_000;

export class TemplateValidationError extends Error {
  constructor(public field: "name" | "subject" | "body", message: string) {
    super(message);
    this.name = "TemplateValidationError";
  }
}

export class TemplateNameConflictError extends Error {
  constructor(public templateName: string) {
    super(`A template named '${templateName}' already exists`);
    this.name = "TemplateNameConflictError";
  }
}

function validateTemplateFields(input: {
  name: string;
  subject: string;
  body: string;
}): void {
  const name = input.name.trim();
  const subject = input.subject.trim();
  const body = input.body; // trailing whitespace in body is allowed

  if (name.length === 0) {
    throw new TemplateValidationError("name", "Name is required");
  }
  if (name.length > MAX_NAME_LEN) {
    throw new TemplateValidationError(
      "name",
      `Name must be ${MAX_NAME_LEN} characters or fewer`
    );
  }
  if (subject.length === 0) {
    throw new TemplateValidationError("subject", "Subject is required");
  }
  if (subject.length > MAX_SUBJECT_LEN) {
    throw new TemplateValidationError(
      "subject",
      `Subject must be ${MAX_SUBJECT_LEN} characters or fewer`
    );
  }
  if (body.trim().length === 0) {
    throw new TemplateValidationError("body", "Body is required");
  }
  if (body.length > MAX_BODY_LEN) {
    throw new TemplateValidationError(
      "body",
      `Body must be ${MAX_BODY_LEN} characters or fewer`
    );
  }
}

/**
 * Detects a Postgres UNIQUE constraint violation from the `pg` driver.
 * `23505` is the SQLSTATE code for unique_violation. This is Postgres-
 * specific — swap if the database changes.
 */
function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}

/**
 * Keep the feature and its schema deployable together. Earlier production
 * releases deployed the template routes before 006-email-templates.sql was run;
 * the guard is idempotent and lets the first authenticated template request
 * safely provision the relation instead of returning a raw missing-table error.
 */
const ensureTemplateSchema = schemaSetup(
  {
    relations: ["email_templates", "idx_email_templates_updated"],
    triggers: { email_templates: ["set_email_templates_updated_at"] },
    functions: ["update_updated_at()"],
  },
  async () => {
    await query(`
      CREATE OR REPLACE FUNCTION update_updated_at()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS email_templates (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await query(`
      CREATE INDEX IF NOT EXISTS idx_email_templates_updated
      ON email_templates(updated_at DESC)
    `);
    await query(`DROP TRIGGER IF EXISTS set_email_templates_updated_at ON email_templates`);
    await query(`
      CREATE TRIGGER set_email_templates_updated_at
      BEFORE UPDATE ON email_templates
      FOR EACH ROW EXECUTE FUNCTION update_updated_at()
    `);
  }
);

export async function listTemplates(): Promise<EmailTemplate[]> {
  await ensureTemplateSchema();
  return query<EmailTemplate>(
    `SELECT id, name, subject, body, created_at, updated_at
     FROM email_templates
     ORDER BY updated_at DESC`
  );
}

export async function getTemplate(id: string): Promise<EmailTemplate | null> {
  await ensureTemplateSchema();
  return queryOne<EmailTemplate>(
    `SELECT id, name, subject, body, created_at, updated_at
     FROM email_templates
     WHERE id = $1`,
    [id]
  );
}

export async function createTemplate(input: {
  name: string;
  subject: string;
  body: string;
}): Promise<EmailTemplate> {
  validateTemplateFields(input);
  await ensureTemplateSchema();
  try {
    const row = await queryOne<EmailTemplate>(
      `INSERT INTO email_templates (name, subject, body)
       VALUES ($1, $2, $3)
       RETURNING id, name, subject, body, created_at, updated_at`,
      [input.name.trim(), input.subject.trim(), input.body]
    );
    if (!row) {
      throw new Error(
        "email_templates INSERT…RETURNING returned no row — unexpected Postgres state, investigate immediately"
      );
    }
    return row;
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new TemplateNameConflictError(input.name.trim());
    }
    throw err;
  }
}

export async function updateTemplate(
  id: string,
  input: { name: string; subject: string; body: string }
): Promise<EmailTemplate | null> {
  validateTemplateFields(input);
  try {
    const row = await queryOne<EmailTemplate>(
      `UPDATE email_templates
       SET name = $2, subject = $3, body = $4, updated_at = NOW()
       WHERE id = $1
       RETURNING id, name, subject, body, created_at, updated_at`,
      [id, input.name.trim(), input.subject.trim(), input.body]
    );
    return row;
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new TemplateNameConflictError(input.name.trim());
    }
    throw err;
  }
}

export async function deleteTemplate(id: string): Promise<boolean> {
  await ensureTemplateSchema();
  const rows = await query<{ id: string }>(
    `DELETE FROM email_templates WHERE id = $1 RETURNING id`,
    [id]
  );
  return rows.length > 0;
}
