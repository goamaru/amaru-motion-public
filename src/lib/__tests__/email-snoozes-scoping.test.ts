import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();
const requireActingUserId = vi.fn();

vi.mock("@/lib/db", () => ({ query, queryOne }));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId }));

async function loadSnoozes() {
  vi.resetModules();
  return import("@/lib/email-snoozes");
}

beforeEach(() => {
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset().mockResolvedValue({
    user_id: "user-arturo",
    thread_id: "thread-1",
    message_id: "message-1",
    subject: "Contract",
    snooze_until: "2026-08-01T12:00:00.000Z",
    created_at: "2026-07-27T12:00:00.000Z",
    updated_at: "2026-07-27T12:00:00.000Z",
  });
  requireActingUserId.mockResolvedValue("user-arturo");
});

/** Statements the module ran, excluding the schema migration. */
function dataStatements(): Array<{ sql: string; params: unknown[] }> {
  return query.mock.calls
    .map(([sql, params]) => ({ sql: String(sql), params: (params ?? []) as unknown[] }))
    .filter(({ sql }) => !/CREATE |ALTER |DO \$\$|UPDATE email_snoozes\s+SET user_id/i.test(sql));
}

describe("email snooze scoping", () => {
  it("reads one thread's snooze only within the acting user's own rows", async () => {
    const { getEmailSnooze } = await loadSnoozes();
    queryOne.mockResolvedValue(null);

    await getEmailSnooze("thread-1");

    const [sql, params] = queryOne.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/user_id\s*=\s*\$/);
    expect(params).toContain("user-arturo");
  });

  it("lists only the acting user's active snoozes", async () => {
    const { listActiveEmailSnoozes } = await loadSnoozes();

    await listActiveEmailSnoozes("2026-07-27T12:00:00.000Z");

    const statement = dataStatements().at(-1)!;
    expect(statement.sql).toMatch(/user_id\s*=\s*\$/);
    expect(statement.params).toContain("user-arturo");
  });

  it("lists only the acting user's due snoozes", async () => {
    const { listDueEmailSnoozes } = await loadSnoozes();

    await listDueEmailSnoozes("2026-07-27T12:00:00.000Z");

    const statement = dataStatements().at(-1)!;
    expect(statement.sql).toMatch(/user_id\s*=\s*\$/);
    expect(statement.params).toContain("user-arturo");
  });

  /* Two people may snooze the same Gmail thread. With thread_id alone as the
     primary key, the second snooze silently overwrote the first. */
  it("keys a snooze by user and thread together, not thread alone", async () => {
    const { upsertEmailSnooze } = await loadSnoozes();

    await upsertEmailSnooze({
      threadId: "thread-1",
      messageId: "message-1",
      subject: "Contract",
      snoozeUntil: "2026-08-01T12:00:00.000Z",
    });

    const [sql, params] = queryOne.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/ON CONFLICT\s*\(\s*user_id\s*,\s*thread_id\s*\)/i);
    expect(params).toContain("user-arturo");
  });

  it("cannot unsnooze a thread belonging to someone else", async () => {
    const { removeEmailSnooze } = await loadSnoozes();

    await removeEmailSnooze("thread-1");

    const statement = dataStatements().at(-1)!;
    expect(statement.sql).toMatch(/DELETE FROM email_snoozes/i);
    expect(statement.sql).toMatch(/user_id\s*=\s*\$/);
    expect(statement.params).toContain("user-arturo");
  });
});
