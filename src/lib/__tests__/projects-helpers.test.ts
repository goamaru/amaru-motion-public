import { describe, it, expect } from "vitest";
import {
  PROJECT_STATUS_META,
  buildProjectSubline,
  computeProjectProgress,
  deriveProjectStatusPill,
  humanizeProjectDeadline,
} from "@/lib/projects-helpers";
import type { Project } from "@/lib/types";

describe("deriveProjectStatusPill", () => {
  it("maps a completed project to done regardless of health", () => {
    expect(deriveProjectStatusPill({ status: "completed", health: undefined })).toBe("done");
    expect(deriveProjectStatusPill({ status: "completed", health: "on_track" })).toBe("done");
    expect(deriveProjectStatusPill({ status: "completed", health: "at_risk" })).toBe("done");
    expect(deriveProjectStatusPill({ status: "completed", health: "behind" })).toBe("done");
  });

  it("reads the shared plan tone first, so the row matches the timeline and Home", () => {
    expect(deriveProjectStatusPill({ status: "active", plan_tone: "action" })).toBe("needs-you");
    expect(deriveProjectStatusPill({ status: "active", plan_tone: "attention" })).toBe("at-risk");
    expect(deriveProjectStatusPill({ status: "active", plan_tone: "on_track" })).toBe("on-track");
    expect(deriveProjectStatusPill({ status: "active", plan_tone: "upcoming" })).toBe("upcoming");
    expect(deriveProjectStatusPill({ status: "active", plan_tone: "complete" })).toBe("done");
    // The tone wins over an older health value.
    expect(deriveProjectStatusPill({ status: "active", plan_tone: "attention", health: "behind" })).toBe("at-risk");
  });

  it("falls back to health for an answer without a plan tone", () => {
    expect(deriveProjectStatusPill({ status: "active", health: "on_track" })).toBe("on-track");
    expect(deriveProjectStatusPill({ status: "active", health: "at_risk" })).toBe("at-risk");
    expect(deriveProjectStatusPill({ status: "active", health: "behind" })).toBe("needs-you");
  });

  it("falls back to on-track for an active project with no computed health yet", () => {
    expect(deriveProjectStatusPill({ status: "active", health: undefined })).toBe("on-track");
  });

  it("never invents a status for an unrecognised value", () => {
    expect(
      deriveProjectStatusPill({
        status: "active",
        health: "some_future_value" as unknown as Project["health"],
        plan_tone: "some_future_tone" as unknown as Project["plan_tone"],
      })
    ).toBe("on-track");
  });

  it("resolves archived projects the same way as active ones", () => {
    // The Projects screen never fetches archived rows, but the mapping
    // itself must still be a total function — every real `status` value
    // gets a defined, sensible pill rather than an exception or undefined.
    expect(deriveProjectStatusPill({ status: "archived", health: "on_track" })).toBe("on-track");
    expect(deriveProjectStatusPill({ status: "archived", plan_tone: "action" })).toBe("needs-you");
  });

  it("uses the timeline's status words and theme colours only (no purple, no orange)", () => {
    const allowedColors = new Set(["var(--green)", "var(--red)", "var(--amber)", "var(--blue)"]);
    for (const meta of Object.values(PROJECT_STATUS_META)) {
      expect(allowedColors.has(meta.color)).toBe(true);
    }
    expect(Object.values(PROJECT_STATUS_META).map((meta) => meta.label)).toEqual([
      "On track",
      "Action needed",
      "Needs attention",
      "Upcoming",
      "Done",
    ]);
  });
});

describe("computeProjectProgress", () => {
  it("is 0%, not NaN%, for a project with zero tasks", () => {
    expect(computeProjectProgress(0, 0)).toBe(0);
    expect(Number.isNaN(computeProjectProgress(0, 0))).toBe(false);
  });

  it("is 0%, not 100%, when total is zero even if done is nonzero (bad data)", () => {
    expect(computeProjectProgress(5, 0)).toBe(0);
  });

  it("rounds to the nearest whole percent", () => {
    expect(computeProjectProgress(1, 3)).toBe(33); // 33.33...
    expect(computeProjectProgress(2, 3)).toBe(67); // 66.66...
  });

  it("matches the source design's sample percentages", () => {
    expect(computeProjectProgress(72, 100)).toBe(72);
    expect(computeProjectProgress(18, 45)).toBe(40); // Northwind Rebrand: 40%
    expect(computeProjectProgress(11, 50)).toBe(22); // Brightlane Integration: 22%
    expect(computeProjectProgress(9, 15)).toBe(60); // Cohort Workshop: 60%
  });

  it("is 100% when every task is done", () => {
    expect(computeProjectProgress(4, 4)).toBe(100);
  });

  it("clamps rather than overshoots when done exceeds total", () => {
    expect(computeProjectProgress(9, 4)).toBe(100);
  });

  it("treats negative or non-finite input as 0 instead of throwing or leaking NaN", () => {
    expect(computeProjectProgress(-3, 10)).toBe(0);
    expect(computeProjectProgress(Number.NaN, 10)).toBe(0);
    expect(computeProjectProgress(3, Number.NaN)).toBe(0);
    expect(computeProjectProgress(3, -10)).toBe(0);
  });
});

describe("humanizeProjectDeadline", () => {
  it("reads 'No deadline' when there is none set", () => {
    expect(humanizeProjectDeadline(null)).toBe("No deadline");
    expect(humanizeProjectDeadline(undefined)).toBe("No deadline");
    expect(humanizeProjectDeadline("")).toBe("No deadline");
  });

  it("reads 'No deadline' for an unparseable value instead of throwing", () => {
    expect(humanizeProjectDeadline("not-a-date")).toBe("No deadline");
  });

  it("humanises a date-only deadline as 'Due {Mon} {day}'", () => {
    expect(humanizeProjectDeadline("2026-09-12")).toBe("Due Sep 12");
  });

  it("humanises a full ISO timestamp deadline the same way", () => {
    expect(humanizeProjectDeadline("2026-08-01T00:00:00.000Z")).toBe("Due Aug 1");
  });
});

describe("buildProjectSubline", () => {
  it("falls back to task-completion copy when there is no description", () => {
    expect(buildProjectSubline({ description: null }, 3, 5)).toBe("3 of 5 tasks complete");
  });

  it("reads 'No tasks yet' rather than '0 of 0 tasks complete' for an empty project", () => {
    expect(buildProjectSubline({ description: null }, 0, 0)).toBe("No tasks yet");
  });

  it("singularizes a single-task project", () => {
    expect(buildProjectSubline({ description: null }, 1, 1)).toBe("1 of 1 task complete");
  });

  it("prefixes with the real description when one is set", () => {
    expect(buildProjectSubline({ description: "Internal" }, 3, 5)).toBe(
      "Internal · 3 of 5 tasks complete"
    );
  });

  it("trims whitespace-only descriptions down to the task-completion fallback", () => {
    expect(buildProjectSubline({ description: "   " }, 2, 4)).toBe("2 of 4 tasks complete");
  });
});
