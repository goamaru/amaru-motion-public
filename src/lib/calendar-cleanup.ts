import { deleteEvent } from "@/lib/google-calendar";

/**
 * Shared "delete these tracked hold events" primitive, used by the holds API
 * routes and the expiry sweeper. All-or-nothing by contract: callers only
 * mutate their ledger row after this resolves, so Calendar and the DB cannot
 * disagree about what is still reserved.
 */
export class CalendarCleanupError extends Error {}

export function isMissingCalendarEventError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown };
  };
  const status = Number(
    candidate.response?.status ?? candidate.status ?? candidate.code
  );
  return status === 404 || status === 410;
}

export async function deleteCalendarEvents(eventIds: string[]): Promise<void> {
  const uniqueEventIds = [...new Set(eventIds.filter(Boolean))];
  const failures: string[] = [];

  await Promise.all(
    uniqueEventIds.map(async (eventId) => {
      try {
        await deleteEvent(eventId);
      } catch (error) {
        // Retrying a partially completed cleanup is safe when Google reports
        // that an event deleted by the first attempt is already gone.
        if (!isMissingCalendarEventError(error)) failures.push(eventId);
      }
    })
  );

  if (failures.length > 0) {
    throw new CalendarCleanupError(
      `Could not discard ${failures.length} calendar hold${failures.length === 1 ? "" : "s"}. Nothing was marked complete; retry the action.`
    );
  }
}
