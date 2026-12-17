/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CalendarAgenda, eventsForAgendaDay } from "../calendar-agenda";
import type { CalendarEvent } from "@/lib/types";
const event = (id: string, start: string, end: string, isAllDay = false): CalendarEvent => ({ id, summary: id, start, end, isAllDay, attendees: [] });
afterEach(cleanup);
describe("Calendar agenda", () => {
  it("uses exclusive all-day end dates and includes overnight events on both days", () => {
    const allDay = event("offsite", "2026-10-05", "2026-10-07", true);
    const overnight = event("overnight", new Date(2026, 9, 5, 23).toISOString(), new Date(2026, 9, 6, 1).toISOString());
    const events = [overnight, allDay];
    expect(eventsForAgendaDay(events, new Date(2026, 9, 5)).map((e) => e.id)).toEqual(["offsite", "overnight"]);
    expect(eventsForAgendaDay(events, new Date(2026, 9, 6)).map((e) => e.id)).toEqual(["offsite", "overnight"]);
    expect(eventsForAgendaDay(events, new Date(2026, 9, 7))).toEqual([]);
  });
  it("sorts timed events by actual time across UTC offsets", () => {
    const early = event("earlier", "2026-10-05T09:00:00-04:00", "2026-10-05T09:30:00-04:00");
    const late = event("later", "2026-10-05T08:00:00-07:00", "2026-10-05T08:30:00-07:00");
    expect(eventsForAgendaDay([late, early], new Date(2026, 9, 5)).map((e) => e.id)).toEqual(["earlier", "later"]);
  });
  it("opens an event using its id and offers creation in an empty week", () => {
    const onOpenEvent = vi.fn(); const onCreateEvent = vi.fn();
    const props = { days: [new Date(2026, 9, 5)], loading: false, onOpenEvent, onCreateEvent };
    const { rerender } = render(<CalendarAgenda {...props} events={[event("Planning", "2026-10-05", "2026-10-06", true)]} />);
    fireEvent.click(screen.getByRole("button", { name: /Planning/ }));
    expect(onOpenEvent).toHaveBeenCalledWith("Planning");
    rerender(<CalendarAgenda {...props} events={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "New event" }));
    expect(onCreateEvent).toHaveBeenCalledOnce();
  });
});
