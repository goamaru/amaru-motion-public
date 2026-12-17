import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { listEvents, listInboxMessages, query } = vi.hoisted(() => ({
  listEvents: vi.fn(),
  listInboxMessages: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/google-calendar", () => ({ listEvents }));
vi.mock("@/lib/google-gmail", () => ({ listInboxMessages }));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn(async () => "America/New_York") }));
vi.mock("@/lib/acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-1"),
}));
vi.mock("@/lib/hold-ownership", () => ({
  ensureHoldOwnership: vi.fn().mockResolvedValue(undefined),
}));

async function loadBriefing() {
  vi.resetModules();
  const { buildBriefingData } = await import("@/lib/briefing");
  return buildBriefingData();
}

function inboxMessage(id: string, from: string) {
  return {
    id,
    threadId: `thread-${id}`,
    from,
    to: "arturo@goamaru.com",
    subject: "You have a new message",
    snippet: "Open this message",
    date: "2026-07-21T12:00:00.000Z",
    isRead: false,
  };
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  listEvents.mockReset();
  listInboxMessages.mockReset();
  query.mockReset();
  listEvents.mockResolvedValue([]);
  // The CRM is left unmocked here, so its read fails as a signed-out one does and the briefing logs it. Not what these tests are about.
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

describe("briefing WAITING identity", () => {
  it("preserves ids for distinct email threads and pending holds with identical labels", async () => {
    listInboxMessages.mockResolvedValue([
      inboxMessage("message-a", '"LinkedIn" <messages-noreply@linkedin.com>'),
      inboxMessage("message-b", '"LinkedIn" <invitations-noreply@linkedin.com>'),
    ]);
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM tasks")) return [];
      if (sql.includes("FROM holds")) {
        return [
          { id: "hold-a", prospect_name: "Jane Doe", expires_at: null, status: "pending" },
          { id: "hold-b", prospect_name: "Jane Doe", expires_at: null, status: "pending" },
        ];
      }
      return [];
    });

    const briefing = await loadBriefing();

    expect(briefing.emails.items.map((email) => email.id)).toEqual(["message-a", "message-b"]);
    expect(briefing.emails.items.map((email) => email.from)).toEqual(["LinkedIn", "LinkedIn"]);
    expect(briefing.holds.items.map((hold) => hold.id)).toEqual(["hold-a", "hold-b"]);
    expect(briefing.holds.items.map((hold) => hold.expiresAt)).toEqual([null, null]);
  });

  it("selects the hold id from the database", async () => {
    listInboxMessages.mockResolvedValue([]);
    query.mockResolvedValue([]);

    await loadBriefing();

    const holdSql = query.mock.calls
      .map(([sql]) => String(sql))
      .find((sql) => sql.includes("FROM holds"));
    expect(holdSql).toMatch(/SELECT[\s\S]*\bid\b/);
  });
});
