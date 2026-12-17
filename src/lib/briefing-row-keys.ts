import type { BriefingData } from "./briefing";

type CalendarItem = Pick<BriefingData["calendar"]["events"][number], "id">;
type TaskItem = Pick<BriefingData["tasks"]["items"][number], "id">;
type WaitingItem = Pick<
  BriefingData["emails"]["items"][number] | BriefingData["holds"]["items"][number],
  "id"
>;

export function briefingCalendarRowKey(event: CalendarItem): string {
  return event.id;
}

export function briefingTaskRowKey(task: TaskItem): string {
  return task.id;
}

export function briefingWaitingRowKey(kind: "email" | "hold", item: WaitingItem): string {
  return `${kind}-${item.id}`;
}
