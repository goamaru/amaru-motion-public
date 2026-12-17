import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();
const requireActingUserId = vi.fn();
const sendEmail = vi.fn();
const rememberEmailRecipients = vi.fn();

vi.mock("@/lib/db", () => ({ query, queryOne }));
vi.mock("@/lib/google-gmail", () => ({ sendEmail }));
vi.mock("@/lib/email-contacts", () => ({ rememberEmailRecipients }));

/* The real runAsUser, so the test observes actual async-context propagation
   rather than a stub that merely records the intent. */
vi.mock("@/lib/acting-user", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const store = new AsyncLocalStorage<string>();
  return {
    requireActingUserId: async () => store.getStore() ?? requireActingUserId(),
    runAsUser: <T>(userId: string, work: () => Promise<T>) => store.run(userId, work),
  };
});

async function loadOutbox() {
  vi.resetModules();
  return import("@/lib/email-outbox");
}

function outboxRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    user_id: "user-owner",
    to_address: "client@example.com",
    cc: null,
    subject: "Contract",
    body: "Text",
    html_body: null,
    attachments_json: null,
    thread_id: null,
    in_reply_to: null,
    references_header: null,
    mode: "new",
    status: "sending",
    send_at: "2026-07-27T12:00:00.000Z",
    attempts: 1,
    last_error: null,
    gmail_message_id: null,
    gmail_thread_id: null,
    sent_at: null,
    cancelled_at: null,
    created_at: "2026-07-27T12:00:00.000Z",
    updated_at: "2026-07-27T12:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset().mockResolvedValue(outboxRow());
  requireActingUserId.mockReset().mockResolvedValue("user-arturo");
  sendEmail.mockReset().mockResolvedValue({ id: "sent-1", threadId: "thread-1" });
  rememberEmailRecipients.mockReset().mockResolvedValue(undefined);
});

function dataStatements(): Array<{ sql: string; params: unknown[] }> {
  return query.mock.calls
    .map(([sql, params]) => ({ sql: String(sql), params: (params ?? []) as unknown[] }))
    .filter(({ sql }) => !/CREATE |ALTER |DO \$\$|COMMENT /i.test(sql));
}

describe("outbox ownership", () => {
  it("records who queued a message", async () => {
    const { queueEmail } = await loadOutbox();

    await queueEmail({ to: "client@example.com", subject: "Contract", body: "Text" });

    const [sql, params] = queryOne.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/INSERT INTO email_outbox/i);
    expect(sql).toMatch(/user_id/);
    expect(params).toContain("user-arturo");
  });

  it("shows a user only their own queued mail", async () => {
    const { listEmailOutboxItems } = await loadOutbox();

    await listEmailOutboxItems();

    const statement = dataStatements().at(-1)!;
    expect(statement.sql).toMatch(/user_id\s*=\s*\$/);
    expect(statement.params).toContain("user-arturo");
  });

  // The waiting reply is drawn in its conversation, even after a reload.
  it("lists each waiting email with what it says", async () => {
    query.mockImplementation(async (sql: string) =>
      /FROM email_outbox/i.test(sql)
        ? [outboxRow({ status: "queued", thread_id: "thread-1", html_body: "<p>Tuesday works.</p>" })]
        : []
    );
    const { listEmailOutboxItems } = await loadOutbox();

    const [item] = await listEmailOutboxItems();

    expect(item).toMatchObject({ id: "row-1", threadId: "thread-1", htmlBody: "<p>Tuesday works.</p>" });
  });

  it("will not cancel a message queued by someone else", async () => {
    const { cancelEmailOutboxItem } = await loadOutbox();

    await cancelEmailOutboxItem("row-1");

    const [sql, params] = queryOne.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/user_id\s*=\s*\$/);
    expect(params).toContain("user-arturo");
  });

  /* An Undo whose answer was lost is asked again. Cancelled already, it must
     answer as cancelled — not as "too late", which would mean it was sent. */
  it("answers a second cancel with the email it already cancelled", async () => {
    queryOne
      .mockResolvedValueOnce(null) // Nothing left to cancel...
      .mockResolvedValueOnce(outboxRow({ status: "cancelled" })); // ...because it was.
    const { cancelEmailOutboxItem } = await loadOutbox();

    const item = await cancelEmailOutboxItem("row-1");

    expect(item?.status).toBe("cancelled");
    const [sql, params] = queryOne.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/user_id\s*=\s*\$/);
    expect(params).toContain("user-arturo");
  });

  it("reports an email already on its way as it stands", async () => {
    queryOne.mockResolvedValueOnce(null).mockResolvedValueOnce(outboxRow({ status: "sent" }));
    const { cancelEmailOutboxItem } = await loadOutbox();

    expect((await cancelEmailOutboxItem("row-1"))?.status).toBe("sent");
  });

  it("will not retry a message queued by someone else", async () => {
    const { retryEmailOutboxItem } = await loadOutbox();

    await retryEmailOutboxItem("row-1");

    const [sql, params] = queryOne.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/user_id\s*=\s*\$/);
    expect(params).toContain("user-arturo");
  });

  it("will not send a message queued by someone else ahead of schedule", async () => {
    const { sendEmailOutboxItemNow } = await loadOutbox();

    await sendEmailOutboxItemNow("row-1");

    const claim = queryOne.mock.calls.find(([sql]) =>
      /SET status = 'sending'/i.test(String(sql))
    ) as [string, unknown[]];
    expect(claim[0]).toMatch(/user_id\s*=\s*\$/);
    expect(claim[1]).toContain("user-arturo");
  });
});

describe("outbox delivery", () => {
  /* The reason ownership is stored rather than inferred: the worker drains
     one queue for everybody, so each message must be sent from the mailbox
     that composed it — never from whoever happens to be signed in. */
  it("sends each queued message as the user who queued it", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();
    requireActingUserId.mockRejectedValue(new Error("no session in a worker"));

    query.mockImplementation(async (sql: string) =>
      /SET status = 'sending'/i.test(String(sql))
        ? [outboxRow({ id: "row-a", user_id: "user-a" }), outboxRow({ id: "row-b", user_id: "user-b" })]
        : []
    );
    queryOne.mockImplementation(async () => outboxRow());

    const sendersSeen: string[] = [];
    sendEmail.mockImplementation(async () => {
      const { requireActingUserId: current } = await import("@/lib/acting-user");
      sendersSeen.push(await current());
      return { id: "sent", threadId: "thread" };
    });

    await processDueEmailOutboxItems();

    expect(sendersSeen).toEqual(["user-a", "user-b"]);
  });

  it("refuses to deliver a row whose owner was never recorded", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();

    query.mockImplementation(async (sql: string) =>
      /SET status = 'sending'/i.test(String(sql))
        ? [outboxRow({ id: "row-orphan", user_id: null })]
        : []
    );

    await processDueEmailOutboxItems();

    expect(sendEmail).not.toHaveBeenCalled();
  });
});
