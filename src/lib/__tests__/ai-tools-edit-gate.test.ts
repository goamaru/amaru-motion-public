import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The guest gate on this deployment.
 *
 * The local Motion build parks edits that touch other people in a
 * pending-action record and has the user confirm them in the chat UI. There is
 * no such table, route or card here yet, so the same situations are REFUSED
 * outright. These tests pin that: the refusal is the safety mechanism, so if
 * someone later relaxes it without porting the confirmation flow, this fails.
 */

const getEvent = vi.fn();
const listEvents = vi.fn();
const rescheduleCalendarEvent = vi.fn();
const removeCalendarEvent = vi.fn();
const updateCalendarEventDetails = vi.fn();

vi.mock("@/lib/google-calendar", () => ({
  getEvent: (...a: unknown[]) => getEvent(...a),
  listEvents: (...a: unknown[]) => listEvents(...a),
  createEvent: vi.fn(),
}));
vi.mock("@/lib/calendar-edit", () => ({
  rescheduleCalendarEvent: (...a: unknown[]) => rescheduleCalendarEvent(...a),
  removeCalendarEvent: (...a: unknown[]) => removeCalendarEvent(...a),
  updateCalendarEventDetails: (...a: unknown[]) => updateCalendarEventDetails(...a),
  AllDayEditError: class extends Error {},
}));
vi.mock("@/lib/db", () => ({ query: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn().mockResolvedValue("America/New_York"),
}));

const { executeTool } = await import("@/lib/ai-tools");

const solo = {
  id: "e1",
  summary: "Focus block",
  start: { dateTime: "2026-07-24T10:00:00-04:00" },
  end: { dateTime: "2026-07-24T11:00:00-04:00" },
};
const withGuests = {
  ...solo,
  summary: "Client call",
  attendees: [
    { email: "arturo@goamaru.com", self: true },
    { email: "dana@client.com" },
    { email: "sam@client.com" },
  ],
};

const noWritesHappened = () => {
  expect(rescheduleCalendarEvent).not.toHaveBeenCalled();
  expect(removeCalendarEvent).not.toHaveBeenCalled();
  expect(updateCalendarEventDetails).not.toHaveBeenCalled();
};

beforeEach(() => {
  getEvent.mockReset().mockResolvedValue(solo);
  listEvents.mockReset().mockResolvedValue([]);
  rescheduleCalendarEvent.mockReset().mockResolvedValue({ id: "e1", summary: "Focus block" });
  removeCalendarEvent.mockReset().mockResolvedValue({ id: "e1", summary: "Focus block" });
  updateCalendarEventDetails.mockReset().mockResolvedValue({ id: "e1", summary: "Renamed" });
});

describe("event_id is mandatory", () => {
  it.each(["move_calendar_event", "update_calendar_event", "delete_calendar_event"])(
    "%s refuses without an event_id",
    async (tool) => {
      const r = await executeTool(tool, {
        start_time: "2026-07-24T14:00:00",
        end_time: "2026-07-24T15:00:00",
        title: "t",
      });
      expect(r.success).toBe(false);
      expect(r.error).toContain("event_id");
      noWritesHappened();
    }
  );
});

describe("events with other attendees are refused, not silently emailed", () => {
  beforeEach(() => getEvent.mockResolvedValue(withGuests));

  it("refuses to move one, and names who would have been emailed", async () => {
    const r = await executeTool("move_calendar_event", {
      event_id: "e1",
      start_time: "2026-07-24T14:00:00",
      end_time: "2026-07-24T15:00:00",
    });
    expect(r.success).toBe(false);
    expect(r.error).toContain("dana@client.com");
    expect(r.error).toContain("sam@client.com");
    expect(r.error).toContain("Google Calendar");
    noWritesHappened();
  });

  it("refuses to update one", async () => {
    const r = await executeTool("update_calendar_event", {
      event_id: "e1",
      title: "Renamed",
    });
    expect(r.success).toBe(false);
    expect(r.error).toContain("2 other attendees");
    noWritesHappened();
  });

  it("refuses to delete one", async () => {
    const r = await executeTool("delete_calendar_event", { event_id: "e1" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("attendee");
    noWritesHappened();
  });

  // self:true is the user's own row on their own event. Counting it would make
  // every solo event look like it had a guest and block all editing.
  it("does not count the user's own attendee row as a guest", async () => {
    getEvent.mockResolvedValue({
      ...solo,
      attendees: [{ email: "arturo@goamaru.com", self: true }],
    });
    const r = await executeTool("delete_calendar_event", { event_id: "e1" });
    expect(r.success).toBe(true);
    expect(removeCalendarEvent).toHaveBeenCalledWith("e1");
  });
});

describe("solo events edit normally", () => {
  it("moves one", async () => {
    const r = await executeTool("move_calendar_event", {
      event_id: "e1",
      start_time: "2026-07-24T14:00:00",
      end_time: "2026-07-24T15:00:00",
    });
    expect(r.success).toBe(true);
    expect(rescheduleCalendarEvent).toHaveBeenCalledWith("e1", {
      start: "2026-07-24T14:00:00",
      end: "2026-07-24T15:00:00",
      timeZone: "America/New_York",
    });
  });

  it("updates title/location without touching the time", async () => {
    const r = await executeTool("update_calendar_event", {
      event_id: "e1",
      title: "Renamed",
      location: "Room 2",
    });
    expect(r.success).toBe(true);
    expect(updateCalendarEventDetails).toHaveBeenCalledWith("e1", {
      summary: "Renamed",
      description: undefined,
      location: "Room 2",
    });
  });

  it("refuses an update that changes nothing", async () => {
    const r = await executeTool("update_calendar_event", { event_id: "e1" });
    expect(r.success).toBe(false);
    expect(updateCalendarEventDetails).not.toHaveBeenCalled();
  });
});

describe("ambiguous dates are refused rather than guessed", () => {
  // With no confirmation surface, resolving "next Tuesday" to the soonest
  // future Tuesday could relocate a real meeting to a day the user did not
  // mean, with no chance to catch it.
  it("refuses a bare weekday", async () => {
    const r = await executeTool("move_calendar_event", {
      event_id: "e1",
      start_time: "next Tuesday at 2pm",
      end_time: "next Tuesday at 3pm",
    });
    expect(r.success).toBe(false);
    expect(r.error).toContain("ambiguous");
    noWritesHappened();
  });

  it("accepts an explicit date", async () => {
    const r = await executeTool("move_calendar_event", {
      event_id: "e1",
      start_time: "2026-07-24T14:00:00",
      end_time: "2026-07-24T15:00:00",
    });
    expect(r.success).toBe(true);
  });

  it("returns a self-correcting message for unparseable input", async () => {
    const r = await executeTool("move_calendar_event", {
      event_id: "e1",
      start_time: "whenever",
      end_time: "later",
    });
    expect(r.success).toBe(false);
    // The model needs today's date and a usable example to fix itself.
    expect(r.error).toContain("ISO 8601");
    noWritesHappened();
  });
});

describe("list_calendar_events", () => {
  it("reports wall-clock times in the scheduling zone, not the server's", async () => {
    listEvents.mockResolvedValue([
      {
        id: "e1",
        summary: "Client call",
        start: { dateTime: "2026-07-24T18:00:00Z" },
        end: { dateTime: "2026-07-24T19:00:00Z" },
        attendees: [{ email: "dana@client.com" }],
      },
    ]);
    const r = await executeTool("list_calendar_events", { date: "2026-07-24" });
    expect(r.success).toBe(true);
    const data = r.data as { timeZone: string; events: Array<Record<string, unknown>> };
    // 18:00Z is 2pm EDT. Under the server's UTC zone this would read "6:00 PM".
    expect(data.events[0].startLocal).toBe("2:00 PM");
    expect(data.events[0].event_id).toBe("e1");
    expect(data.events[0].attendees).toBe(1);
  });

  it("omits cancelled events", async () => {
    listEvents.mockResolvedValue([
      { id: "e1", summary: "Gone", status: "cancelled", start: { dateTime: "2026-07-24T18:00:00Z" } },
    ]);
    const r = await executeTool("list_calendar_events", {});
    const data = r.data as { events: unknown[] };
    expect(data.events).toHaveLength(0);
  });
});
