import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();
const sendEmail = vi.fn();
const recordSentEmail = vi.fn();

vi.mock("@/lib/db", () => ({ query, queryOne }));
vi.mock("@/lib/crm/sent-email", () => ({ recordSentEmail }));
vi.mock("@/lib/google-gmail", () => ({ sendEmail }));
vi.mock("@/lib/email-contacts", () => ({
  rememberEmailRecipients: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/acting-user", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const store = new AsyncLocalStorage<string>();
  return {
    requireActingUserId: async () => {
      const current = store.getStore();
      if (!current) throw new Error("no signed-in user");
      return current;
    },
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
    next_retry_at: null,
    gmail_message_id: null,
    gmail_thread_id: null,
    sent_at: null,
    cancelled_at: null,
    created_at: "2026-07-27T12:00:00.000Z",
    updated_at: "2026-07-27T12:00:00.000Z",
    ...overrides,
  };
}

/** The claim statement, which is the one that decides whose mail is sent. */
function claimStatement(): { sql: string; params: unknown[] } | undefined {
  const call = query.mock.calls.find(([sql]) =>
    /SET status = 'sending'/i.test(String(sql))
  );
  return call && { sql: String(call[0]), params: (call[1] ?? []) as unknown[] };
}

beforeEach(() => {
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset().mockResolvedValue(outboxRow());
  sendEmail.mockReset().mockResolvedValue({ id: "sent-1", threadId: "thread-1" });
  recordSentEmail
    .mockReset()
    .mockResolvedValue({ status: "saved", confirmed: true, conversationId: "c-1" });
});

describe("processDueEmailOutboxItems", () => {
  /* The cron worker exists precisely so that queued mail leaves without a
     browser, which means draining every mailbox, not just one. */
  it("drains every user's due mail when no owner is named", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();

    await processDueEmailOutboxItems();

    expect(claimStatement()?.sql).not.toMatch(/user_id\s*=\s*\$/);
  });

  it("drains only one mailbox when an owner is named", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();

    await processDueEmailOutboxItems({ ownerId: "user-arturo" });

    const claim = claimStatement();
    expect(claim?.sql).toMatch(/user_id\s*=\s*\$/);
    expect(claim?.params).toContain("user-arturo");
  });

  it("sends each claimed message as its own owner", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();
    query.mockImplementation(async (sql: string) =>
      /SET status = 'sending'/i.test(String(sql))
        ? [
            outboxRow({ id: "row-a", user_id: "user-a" }),
            outboxRow({ id: "row-b", user_id: "user-b" }),
          ]
        : []
    );

    const senders: string[] = [];
    sendEmail.mockImplementation(async () => {
      const { requireActingUserId } = await import("@/lib/acting-user");
      senders.push(await requireActingUserId());
      return { id: "sent", threadId: "thread" };
    });

    await processDueEmailOutboxItems();

    expect(senders).toEqual(["user-a", "user-b"]);
  });
});

describe("reclaimStalledOutboxItems", () => {
  /* A worker that dies mid-send leaves a row marked 'sending' forever: the
     claim only ever picks up 'queued', so nothing would touch it again. */
  it("does not silently resend a message that was already handed to Gmail", async () => {
    const { reclaimStalledOutboxItems } = await loadOutbox();
    query.mockResolvedValue([outboxRow({ id: "row-stalled", status: "failed" })]);

    await reclaimStalledOutboxItems();

    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("surfaces a stalled message as failed, with what to check before retrying", async () => {
    const { reclaimStalledOutboxItems } = await loadOutbox();
    query.mockResolvedValue([outboxRow({ id: "row-stalled", status: "failed" })]);

    await reclaimStalledOutboxItems();

    const [sql, params] = query.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/SET status = 'failed'/i);
    expect(sql).toMatch(/status = 'sending'/i);
    expect(String(params?.[0])).toMatch(/sent folder/i);
  });

  it("leaves a send that is merely slow alone", async () => {
    const { reclaimStalledOutboxItems } = await loadOutbox();

    await reclaimStalledOutboxItems(15 * 60_000);

    const [sql, params] = query.mock.calls.at(-1) as [string, unknown[]];
    expect(sql).toMatch(/updated_at\s*<\s*NOW\(\)\s*-/i);
    expect(params).toContain(15 * 60_000);
  });

  it("reports how many messages it recovered", async () => {
    const { reclaimStalledOutboxItems } = await loadOutbox();
    query.mockResolvedValue([
      outboxRow({ id: "a", status: "failed" }),
      outboxRow({ id: "b", status: "failed" }),
    ]);

    expect(await reclaimStalledOutboxItems()).toBe(2);
  });
});

describe("telling the CRM about sent mail", () => {
  /* The CRM used to hear about a reply only at its next five-minute Gmail
     sync, so a Today card kept asking for a reply that had already gone. */
  function claimOne(row: Record<string, unknown>) {
    query.mockImplementation(async (sql: string) =>
      /SET status = 'sending'/i.test(String(sql)) ? [outboxRow(row)] : []
    );
  }

  it("records each sent email as its owner, right after Gmail accepts it", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();
    claimOne({ user_id: "user-a", mode: "reply", thread_id: "thread-1" });
    const owners: string[] = [];
    recordSentEmail.mockImplementation(async () => {
      const { requireActingUserId } = await import("@/lib/acting-user");
      owners.push(await requireActingUserId());
      return { status: "saved", confirmed: true, conversationId: "c-1" };
    });

    await processDueEmailOutboxItems();

    expect(recordSentEmail).toHaveBeenCalledWith(
      { threadId: "thread-1", messageId: "sent-1", mode: "reply" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(owners).toEqual(["user-a"]);
    expect(sendEmail.mock.invocationCallOrder[0]).toBeLessThan(
      recordSentEmail.mock.invocationCallOrder[0]
    );
  });

  it("still reports the email as sent when the CRM cannot record it", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();
    claimOne({ mode: "reply", thread_id: "thread-1" });
    queryOne.mockResolvedValue(outboxRow({ status: "sent" }));
    recordSentEmail.mockRejectedValue(new Error("CRM unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { items } = await processDueEmailOutboxItems();

    expect(items.map((item) => item.status)).toEqual(["sent"]);
    expect(
      queryOne.mock.calls.some(([sql]) =>
        /SET status = '(failed|queued)'/i.test(String(sql))
      )
    ).toBe(false);
  });

  it("tells the CRM nothing when Gmail refuses the email", async () => {
    const { processDueEmailOutboxItems } = await loadOutbox();
    claimOne({ mode: "reply", thread_id: "thread-1" });
    queryOne.mockResolvedValue({ attempts: 1 });
    sendEmail.mockRejectedValue(new Error("Gmail refused"));

    await processDueEmailOutboxItems();

    expect(recordSentEmail).not.toHaveBeenCalled();
  });
});
