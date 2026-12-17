import { describe, expect, it } from "vitest";
import { getCompletedTasks } from "@/lib/task-priority";

// Minimal shapes — getCompletedTasks is structurally typed so the popover can
// pass full Task objects while tests stay terse.
const t = (id: string, status: string, completed_at?: string | null, updated_at?: string | null) => ({
  id,
  status,
  completed_at: completed_at ?? null,
  updated_at: updated_at ?? null,
});

describe("getCompletedTasks", () => {
  it("keeps only done tasks", () => {
    const out = getCompletedTasks([
      t("a", "pending"),
      t("b", "done", "2026-07-20T10:00:00Z"),
      t("c", "in_progress"),
      t("d", "done", "2026-07-20T11:00:00Z"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["d", "b"]);
  });

  it("orders most-recently-completed first", () => {
    const out = getCompletedTasks([
      t("old", "done", "2026-01-01T00:00:00Z"),
      t("new", "done", "2026-07-20T00:00:00Z"),
      t("mid", "done", "2026-04-01T00:00:00Z"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["new", "mid", "old"]);
  });

  it("falls back to updated_at when completed_at is missing", () => {
    // Older done tasks may predate completed_at tracking; without a fallback
    // they'd sort as epoch and bury a genuinely recent completion.
    const out = getCompletedTasks([
      t("hasCompleted", "done", "2026-07-01T00:00:00Z", "2026-07-01T00:00:00Z"),
      t("onlyUpdated", "done", null, "2026-07-20T00:00:00Z"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["onlyUpdated", "hasCompleted"]);
  });

  it("returns an empty array when nothing is done", () => {
    expect(getCompletedTasks([t("a", "pending"), t("b", "waiting")])).toEqual([]);
  });

  it("does not mutate the input array", () => {
    const input = [t("a", "done", "2026-01-01T00:00:00Z"), t("b", "done", "2026-07-01T00:00:00Z")];
    const before = input.map((x) => x.id);
    getCompletedTasks(input);
    expect(input.map((x) => x.id)).toEqual(before);
  });
});
