import { describe, expect, it } from "vitest";
import {
  briefingCalendarRowKey,
  briefingTaskRowKey,
  briefingWaitingRowKey,
} from "@/lib/briefing-row-keys";

describe("briefing row keys", () => {
  it("keys calendar and priority rows on their stable ids", () => {
    expect(briefingCalendarRowKey({ id: "event-a" })).toBe("event-a");
    expect(briefingTaskRowKey({ id: "task-a" })).toBe("task-a");
  });

  it("keeps email and hold ids in separate WAITING namespaces", () => {
    expect(briefingWaitingRowKey("email", { id: "shared-id" })).toBe("email-shared-id");
    expect(briefingWaitingRowKey("hold", { id: "shared-id" })).toBe("hold-shared-id");
  });

  it("does not collapse rows that share all visible text", () => {
    const emails = [{ id: "message-a" }, { id: "message-b" }];
    const holds = [{ id: "hold-a" }, { id: "hold-b" }];
    const keys = [
      ...emails.map((email) => briefingWaitingRowKey("email", email)),
      ...holds.map((hold) => briefingWaitingRowKey("hold", hold)),
    ];

    expect(new Set(keys).size).toBe(4);
  });
});
