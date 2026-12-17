import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();

vi.mock("@/lib/db", () => ({ query, queryOne }));
vi.mock("@/lib/acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-owner"),
}));
vi.mock("@/lib/google-gmail", () => ({
  sendEmail: vi.fn(),
  listMessagesByFolder: vi.fn(),
}));

/* Each module's startup schema, reached the way the app reaches it: through
   the first call a cold instance makes. */
const MODULES = [
  {
    name: "settings",
    coldStart: async () => (await import("@/lib/settings")).getSetting("email_from_name"),
  },
  {
    name: "email outbox",
    coldStart: async () => (await import("@/lib/email-outbox")).listEmailOutboxItems(),
  },
  {
    name: "email contacts",
    coldStart: async () => (await import("@/lib/email-contacts")).rememberEmailRecipients([]),
  },
  {
    name: "email snoozes",
    coldStart: async () => (await import("@/lib/email-snoozes")).getEmailSnooze("thread-1"),
  },
  {
    name: "email templates",
    coldStart: async () => (await import("@/lib/email-templates")).listTemplates(),
  },
  {
    name: "hold ownership",
    coldStart: async () => (await import("@/lib/hold-ownership")).ensureHoldOwnership(),
  },
  {
    name: "hold discovery columns",
    coldStart: async () =>
      (await import("@/lib/hold-discovery-schema")).ensureHoldDiscoveryColumns(),
  },
];

const CATALOG_CHECK = /to_regclass/;
const DDL = /^\s*(?:CREATE|ALTER|DROP|DO|COMMENT|GRANT|REVOKE)\b/i;

let schemaIsCurrent = true;

beforeEach(() => {
  vi.resetModules();
  query.mockReset().mockImplementation(async (sql: string) =>
    CATALOG_CHECK.test(sql) ? [{ current: schemaIsCurrent }] : []
  );
  queryOne.mockReset().mockResolvedValue(null);
});

function ddlSent(): string[] {
  return query.mock.calls.map(([sql]) => String(sql)).filter((sql) => DDL.test(sql));
}

interface Objects {
  relations: string[];
  columns: Record<string, string[]>;
  triggers: Record<string, string[]>;
  functions: string[];
}

function sorted(objects: {
  relations?: string[];
  columns?: Record<string, string[]>;
  triggers?: Record<string, string[]>;
  functions?: string[];
}): Objects {
  const byTable = (map: Record<string, string[]> = {}) =>
    Object.fromEntries(
      Object.entries(map)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([table, names]) => [table, [...names].sort()])
    );
  return {
    relations: [...(objects.relations ?? [])].sort(),
    columns: byTable(objects.columns),
    triggers: byTable(objects.triggers),
    functions: [...(objects.functions ?? [])].sort(),
  };
}

/** What the module told the catalog check to look for. */
function declaredObjects(): Objects {
  const check = query.mock.calls.find(([sql]) => CATALOG_CHECK.test(String(sql)));
  if (!check) throw new Error("The module never checked the catalog.");
  return sorted(JSON.parse(String((check[1] as unknown[])[0])));
}

/** What the DDL itself creates, read from the statements it sent. */
function createdBy(statements: string[]): Objects {
  const relations: string[] = [];
  const columns: Record<string, string[]> = {};
  const triggers: Record<string, string[]> = {};
  const functions: string[] = [];

  for (const statement of statements) {
    const sql = statement.replace(/\s+/g, " ").trim();
    let match: RegExpExecArray | null;
    if ((match = /^CREATE TABLE IF NOT EXISTS (\w+)/i.exec(sql))) {
      relations.push(match[1]);
    } else if ((match = /^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)/i.exec(sql))) {
      relations.push(match[1]);
    } else if ((match = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS /i.exec(sql))) {
      const table = match[1];
      for (const [, column] of sql.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/gi)) {
        (columns[table] ??= []).push(column);
      }
    } else if ((match = /^CREATE TRIGGER (\w+) .*? ON (\w+)/i.exec(sql))) {
      (triggers[match[2]] ??= []).push(match[1]);
    } else if ((match = /^CREATE OR REPLACE FUNCTION (\w+)\(\)/i.exec(sql))) {
      functions.push(`${match[1]}()`);
    } else if (!/^(?:DROP TRIGGER IF EXISTS|DO \$\$)/i.test(sql)) {
      throw new Error(`Teach this test what this startup DDL creates: ${sql.slice(0, 80)}`);
    }
  }

  return sorted({ relations, columns, triggers, functions });
}

describe.each(MODULES)("$name startup schema", ({ coldStart }) => {
  it("runs no DDL on a cold start when the schema is current", async () => {
    schemaIsCurrent = true;

    await coldStart();

    expect(ddlSent()).toEqual([]);
  });

  /* A new ADD COLUMN or CREATE INDEX that the catalog check doesn't know
     about would never reach a database whose older objects all exist. */
  it("checks the catalog for everything its DDL creates", async () => {
    schemaIsCurrent = false;

    await coldStart();

    const statements = ddlSent();
    expect(statements.length).toBeGreaterThan(0);
    expect(declaredObjects()).toEqual(createdBy(statements));
  });
});
