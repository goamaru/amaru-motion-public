import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ auth: vi.fn(), query: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: mock.auth }));
vi.mock("@/lib/db", () => ({ query: mock.query, getDatabaseErrorMessage: () => "Database failed", isDatabaseUnavailableError: () => false }));
import { GET } from "@/app/api/tasks/route";

const parent = { id: "parent", title: "Workshop", priority: 3, deadline: null, status: "pending" };
const child = { ...parent, id: "child", title: "Send agenda", parent_id: "parent" };
const blocker = { id: "dep", task_id: "child", depends_on_id: "approval", depends_on_title: "Approve agenda", depends_on_status: "pending" };
const read = (query = "") => GET(new Request(`https://motion.example.test/api/tasks${query}`));

beforeEach(() => { vi.clearAllMocks(); mock.auth.mockResolvedValue(null); });

describe("task list dependencies", () => {
  it("keeps blockers when flat project tasks are returned for the email task picker", async () => {
    mock.query.mockResolvedValueOnce([{ ...parent }, { ...child }]).mockResolvedValueOnce([blocker]);
    const response = await read("?flat=true");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      expect.objectContaining({ id: "parent", blocked_by: [] }),
      expect.objectContaining({ id: "child", blocked_by: [blocker] }),
    ]);
    expect(mock.query).toHaveBeenCalledTimes(2);
    expect(mock.query.mock.calls[1][1]).toEqual([["parent", "child"]]);
  });

  it("keeps the original nested list and child blockers", async () => {
    mock.query.mockResolvedValueOnce([{ ...parent }]).mockResolvedValueOnce([{ ...child }]).mockResolvedValueOnce([blocker]);
    const response = await read();
    expect((await response.json())[0]).toMatchObject({ id: "parent", blocked_by: [], subtasks: [expect.objectContaining({ id: "child", blocked_by: [blocker] })] });
    expect(mock.query.mock.calls[2][1]).toEqual([["parent", "child"]]);
  });

  it("requires sign-in before reading task or dependency data", async () => {
    mock.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await read("?flat=true")).status).toBe(401);
    expect(mock.query).not.toHaveBeenCalled();
  });
});
