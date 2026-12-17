import { describe, expect, it } from "vitest";
import { getPriorityDisplay } from "@/lib/task-priority";

describe("getPriorityDisplay", () => {
  it("uses the task's own priority when nothing has escalated it", () => {
    expect(getPriorityDisplay({ priority: 2 })).toEqual({ level: 2, label: "High" });
  });

  it("prefers effective_priority so deadline escalation is what the user sees", () => {
    // A Low task due today is escalated to Urgent by decorateTaskPriority.
    // Rendering `priority` here would show "Low" on a task the rest of the app
    // treats as Urgent.
    expect(getPriorityDisplay({ priority: 4, effective_priority: 1 })).toEqual({
      level: 1,
      label: "Urgent",
    });
  });

  it("labels every level on the 1-4 scale", () => {
    expect(getPriorityDisplay({ priority: 1 }).label).toBe("Urgent");
    expect(getPriorityDisplay({ priority: 2 }).label).toBe("High");
    expect(getPriorityDisplay({ priority: 3 }).label).toBe("Medium");
    expect(getPriorityDisplay({ priority: 4 }).label).toBe("Low");
  });

  it("falls back to Low rather than rendering an unstyled pill for junk values", () => {
    // .cmd-pri only has p1-p4 variants. An out-of-range level would render a
    // pill with no background at all, which reads as a UI bug rather than data
    // we failed to understand.
    expect(getPriorityDisplay({ priority: 0 })).toEqual({ level: 4, label: "Low" });
    expect(getPriorityDisplay({ priority: 9 })).toEqual({ level: 4, label: "Low" });
    expect(getPriorityDisplay({ priority: 2.5 })).toEqual({ level: 4, label: "Low" });
  });

  it("falls back to Low when priority is missing or null", () => {
    expect(getPriorityDisplay({})).toEqual({ level: 4, label: "Low" });
    expect(getPriorityDisplay({ priority: null })).toEqual({ level: 4, label: "Low" });
  });

  it("ignores a null effective_priority instead of treating it as a level", () => {
    // `?? ` must not fall through to a null effective_priority, but an explicitly
    // null one should defer to the base priority rather than collapsing to Low.
    expect(getPriorityDisplay({ priority: 2, effective_priority: null })).toEqual({
      level: 2,
      label: "High",
    });
  });
});
