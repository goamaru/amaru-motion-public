/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CommandView } from "../command-view";
import type { CalendarEvent } from "@/lib/types";

/* An event's details say whose its Zoom meeting is. One that came with the
   event (a client's invite, or one added from an email) isn't Motion's to
   create or keep in sync, so the note mustn't promise that. */

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function at(hour: number): string {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour).toISOString();
}

const clientInvite: CalendarEvent = {
  id: "evt-invite",
  summary: "Client call",
  start: at(10),
  end: at(11),
  attendees: [],
  isAllDay: false,
  location: "https://us02web.zoom.us/j/81234567890",
  meetingProvider: "zoom",
  zoomManaged: false,
};

let shown: CalendarEvent;

beforeEach(() => {
  shown = clientInvite;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/settings") return jsonResponse({ zoom: [], google_maps: [] });
      if (url.startsWith("/api/calendar/day")) {
        return jsonResponse({ date: "", dateLabel: "", timeZone: "America/New_York", events: [], openWindows: [] });
      }
      if (url.startsWith("/api/calendar/events?")) return jsonResponse([shown]);
      if (url === `/api/calendar/events/${shown.id}`) return jsonResponse(shown);
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openDetails() {
  render(<CommandView />);
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(shown.summary) }));
}

describe("the Zoom note in an event's details", () => {
  it("says a Zoom meeting that came with the event is left as it is", async () => {
    await openDetails();

    expect(await screen.findByText("This Zoom meeting came with the event, so Motion won't change it or make a new one.")).toBeTruthy();
    expect(screen.queryByText(/will be created automatically/)).toBeNull();
    expect(screen.queryByText(/Zoom is not configured yet/)).toBeNull();
  });

  it("keeps the usual note for a Zoom meeting Motion made", async () => {
    shown = { ...clientInvite, id: "evt-motion", summary: "Coaching session", location: undefined, zoomManaged: true };
    await openDetails();

    expect(await screen.findByText(/Zoom is not configured yet/)).toBeTruthy();
    expect(screen.queryByText(/came with the event/)).toBeNull();
  });
});
