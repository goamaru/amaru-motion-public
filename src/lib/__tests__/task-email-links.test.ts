import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ owner: vi.fn(), query: vi.fn(), queryOne: vi.fn(), ensure: vi.fn() }));
vi.mock("@/lib/acting-user", () => ({ requireActingUserId: mocks.owner }));
vi.mock("@/lib/db", () => ({ query: mocks.query, queryOne: mocks.queryOne }));
vi.mock("@/lib/task-email-schema", () => ({ ensureTaskEmailLinks: mocks.ensure }));
import { addTaskEmailLink, listTaskEmailLinks, removeTaskEmailLink } from "@/lib/task-email-links";
import type { FullMessage } from "@/lib/google-gmail";

const message: FullMessage = {
  id: "m1", threadId: "t1", from: "Dana", to: "Me", subject: "Event", date: "Thursday",
  snippet: "Preview", body: "Private body", isRead: true, attachments: [
    { attachmentId: "file1", filename: "agenda.pdf", mimeType: "application/pdf", size: 50, disposition: "attachment" },
    { attachmentId: "logo1", filename: "logo.png", mimeType: "image/png", size: 20, disposition: "inline" },
  ],
};
const row = { message_id: "m1", thread_id: "t1", from_address: "Dana", to_address: "Me", subject: "Event", message_date: "Thursday", snippet: "Preview", attachment_count: 1, created_at: new Date("2026-10-22T12:00:00Z") };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.owner.mockResolvedValue("owner");
  mocks.query.mockResolvedValue([row]);
  mocks.queryOne.mockResolvedValue(row);
});

describe("task email link storage", () => {
  it("binds listing to the acting account and task", async () => {
    expect(await listTaskEmailLinks("task1")).toEqual([{
      messageId: "m1", threadId: "t1", subject: "Event", from: "Dana", to: "Me", date: "Thursday",
      snippet: "Preview", attachmentCount: 1, createdAt: "2026-10-22T12:00:00.000Z",
    }]);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("WHERE task_id = $1 AND user_id = $2"), ["task1", "owner"]);
  });

  it("inserts only bounded metadata, preserving existing task notes and original source", async () => {
    await addTaskEmailLink("task1", message);
    const [sql, values] = mocks.queryOne.mock.calls[0];
    expect(sql).toContain("ON CONFLICT (task_id, user_id, message_id)");
    expect(sql).not.toMatch(/UPDATE\s+tasks/i);
    expect(sql).not.toContain("source_ref");
    expect(sql).not.toContain("description");
    expect(values).toEqual(["task1", "owner", "m1", "t1", "Event", "Dana", "Me", "Thursday", "Preview", 1]);
    expect(values).not.toContain(message.body);
  });

  it("scopes removal to this task, message and account only", async () => {
    await removeTaskEmailLink("task1", "m1");
    expect(mocks.query).toHaveBeenCalledExactlyOnceWith(
      "DELETE FROM task_email_links WHERE task_id = $1 AND user_id = $2 AND message_id = $3",
      ["task1", "owner", "m1"],
    );
  });

  it("does not run DDL or SQL if the acting account is unavailable", async () => {
    mocks.owner.mockRejectedValue(new Error("No account"));
    await expect(listTaskEmailLinks("task1")).rejects.toThrow("No account");
    await expect(addTaskEmailLink("task1", message)).rejects.toThrow("No account");
    await expect(removeTaskEmailLink("task1", "m1")).rejects.toThrow("No account");
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.queryOne).not.toHaveBeenCalled();
  });

  it("keeps startup SQL identical to the migration", async () => {
    const { TASK_EMAIL_LINKS_SQL } = await vi.importActual<typeof import("@/lib/task-email-schema")>("@/lib/task-email-schema");
    expect(TASK_EMAIL_LINKS_SQL.trim()).toBe(readFileSync("supabase/migrations/20261022220123_task_email_links.sql", "utf8").trim());
  });
});
