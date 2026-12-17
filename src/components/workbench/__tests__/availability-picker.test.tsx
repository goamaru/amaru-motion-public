/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AvailabilityPicker, MiniMonth } from "../availability-picker";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Monday Sept 7 2026: one meeting, two open windows around it. */
const DAY = {
  date: "2026-09-07",
  dateLabel: "Monday, September 7",
  timeZone: "America/New_York",
  timeZoneAbbr: "EDT",
  events: [
    {
      id: "m1",
      summary: "NOPI sync",
      start: "2026-09-07T14:00:00.000Z",
      end: "2026-09-07T15:00:00.000Z",
      isAllDay: false,
    },
  ],
  openWindows: [
    {
      start: "2026-09-07T13:00:00.000Z",
      end: "2026-09-07T13:45:00.000Z",
      startLabel: "9:00 AM",
      endLabel: "9:45 AM",
      durationMinutes: 45,
    },
    {
      start: "2026-09-07T15:15:00.000Z",
      end: "2026-09-07T21:00:00.000Z",
      startLabel: "11:15 AM",
      endLabel: "5:00 PM",
      durationMinutes: 345,
    },
  ],
};

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/calendar/day")) return jsonResponse(DAY);
      if (url.startsWith("/api/calendar/events")) return jsonResponse(DAY.events);
      throw new Error(`unexpected fetch ${url}`);
    })
  );
});

describe("AvailabilityPicker", () => {
  it("shows the chosen day's agenda and open windows", async () => {
    render(
      <AvailabilityPicker
        selectedDate={new Date(2026, 8, 7)}
        onSelectDate={vi.fn()}
        onPickWindow={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByText("NOPI sync")).toBeTruthy());
    expect(screen.getByText("Monday, September 7")).toBeTruthy();
    expect(screen.getByText("9:00 AM – 9:45 AM")).toBeTruthy();
    expect(screen.getByText("11:15 AM – 5:00 PM")).toBeTruthy();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const dayCall = fetchMock.mock.calls.find(([url]) =>
      String(url).startsWith("/api/calendar/day")
    );
    expect(String(dayCall?.[0])).toBe("/api/calendar/day?date=2026-09-07&min=30");
  });

  it("hands back a window trimmed to the requested duration", async () => {
    const onPickWindow = vi.fn();
    render(
      <AvailabilityPicker
        selectedDate={new Date(2026, 8, 7)}
        onSelectDate={vi.fn()}
        onPickWindow={onPickWindow}
        durationMinutes={30}
      />
    );

    fireEvent.click(await screen.findByText("9:00 AM – 9:45 AM"));

    expect(onPickWindow).toHaveBeenCalledTimes(1);
    const [start, end] = onPickWindow.mock.calls[0] as [Date, Date];
    expect(start.toISOString()).toBe("2026-09-07T13:00:00.000Z");
    // 45 minutes were open; the form asked for 30.
    expect(end.toISOString()).toBe("2026-09-07T13:30:00.000Z");
  });

  it("selects another day with one click on the mini month", async () => {
    const onSelectDate = vi.fn();
    render(
      <AvailabilityPicker
        selectedDate={new Date(2026, 8, 7)}
        onSelectDate={onSelectDate}
      />
    );

    fireEvent.click(screen.getByRole("gridcell", { name: "Tuesday, September 8" }));

    expect(onSelectDate).toHaveBeenCalledTimes(1);
    const [picked] = onSelectDate.mock.calls[0] as [Date];
    expect(picked.getMonth()).toBe(8);
    expect(picked.getDate()).toBe(8);
  });

  it("marks days that have events with a dot", async () => {
    render(
      <AvailabilityPicker selectedDate={new Date(2026, 8, 7)} onSelectDate={vi.fn()} />
    );

    await waitFor(() =>
      expect(
        screen
          .getByRole("gridcell", { name: "Monday, September 7" })
          .classList.contains("has-events")
      ).toBe(true)
    );
  });

  it("reports a failed day lookup instead of showing a stale day", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        String(input).startsWith("/api/calendar/day")
          ? ({
              ok: false,
              status: 503,
              json: async () => ({ error: "Google Calendar is unavailable" }),
            } as unknown as Response)
          : jsonResponse([])
      )
    );

    render(
      <AvailabilityPicker selectedDate={new Date(2026, 8, 7)} onSelectDate={vi.fn()} />
    );

    expect(await screen.findByText("Google Calendar is unavailable")).toBeTruthy();
    expect(screen.queryByText("NOPI sync")).toBeNull();
  });
});

describe("MiniMonth", () => {
  it("pages months without losing the selection", () => {
    const onMonthChange = vi.fn();
    render(
      <MiniMonth
        selected={new Date(2026, 8, 7)}
        onSelect={vi.fn()}
        onMonthChange={onMonthChange}
      />
    );

    expect(screen.getByText("September 2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("October 2026")).toBeTruthy();
    expect(onMonthChange).toHaveBeenCalledTimes(1);
    // The selected day is not in October, so nothing is marked selected.
    expect(screen.queryByRole("gridcell", { selected: true })).toBeNull();
  });
});
