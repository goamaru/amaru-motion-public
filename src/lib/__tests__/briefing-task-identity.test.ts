import { beforeEach, describe, expect, it, vi } from "vitest";

const { listEvents, listInboxMessages, query } = vi.hoisted(() => ({
  listEvents: vi.fn(),
  listInboxMessages: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/acting-user",()=>({requireActingUserId:vi.fn(async()=>"00000000-0000-4000-8000-000000000001")}));
vi.mock("@/lib/crm/store/today",()=>({todayWithCounts:vi.fn(async()=>({rows:[],counts:{your_move:0,follow_up:0,coming_up:0,not_contacted:0}}))}));
vi.mock("@/lib/google-calendar", () => ({ listEvents }));
vi.mock("@/lib/google-gmail", () => ({ listInboxMessages }));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn(async () => "America/New_York") }));

// buildBriefingData memoizes into a module-level TTL cache, so each test needs a
// fresh module instance to observe its own fixture rather than the previous one.
async function loadBriefing() {
  vi.resetModules();
  const { buildBriefingData } = await import("@/lib/briefing");
  return buildBriefingData();
}

function taskRow(overrides: Record<string, unknown>) {
  return {
    title: "Re: Job Search Update",
    priority: 3,
    deadline: null,
    estimated_minutes: null,
    scheduled_start: null,
    status: "pending",
    created_at: "2026-07-20T12:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  listEvents.mockReset();
  listInboxMessages.mockReset();
  query.mockReset();
  listEvents.mockResolvedValue([]);
  listInboxMessages.mockResolvedValue([]);
});

describe("briefing task identity", () => {
  it("gives every task a distinct id even when title and deadline are identical", async () => {
    query.mockImplementation(async (sql: string) =>
      sql.includes("FROM tasks")
        ? [
            taskRow({ id: "task-a" }),
            taskRow({ id: "task-b" }),
            taskRow({ id: "task-c" }),
          ]
        : []
    );

    const briefing = await loadBriefing();
    const ids = briefing.tasks.items.map((task) => task.id);

    expect(briefing.tasks.items).toHaveLength(3);
    expect(ids).toEqual(["task-a", "task-b", "task-c"]);
    expect(new Set(ids).size).toBe(3);
  });

  it("selects the task id from the database", async () => {
    query.mockImplementation(async (sql: string) =>
      sql.includes("FROM tasks") ? [taskRow({ id: "task-a" })] : []
    );

    await loadBriefing();

    const taskSql = query.mock.calls
      .map(([sql]) => String(sql))
      .find((sql) => sql.includes("FROM tasks"));

    expect(taskSql).toMatch(/SELECT[\s\S]*\bid\b/);
  });
});
