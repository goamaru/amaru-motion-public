/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CommandView } from "../command-view";

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response;
}

const createdEvent = {
  id: "new-event",
  summary: "Planning session",
  start: "2026-09-13T16:30:00.000Z",
  end: "2026-09-13T17:00:00.000Z",
  attendees: [],
  isAllDay: false,
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/settings") return jsonResponse({ zoom: [], google_maps: [] });
      if (url.startsWith("/api/calendar/day")) {
        return jsonResponse({
          date: "2026-09-13",
          dateLabel: "Sunday, September 13",
          timeZone: "America/New_York",
          events: [],
          openWindows: [],
        });
      }
      if (url === "/api/calendar/events" && init?.method === "POST") {
        return jsonResponse(createdEvent);
      }
      if (url.startsWith("/api/calendar/events")) return jsonResponse([]);
      throw new Error(`unexpected fetch ${url}`);
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CommandView quick event creation", () => {
  it("starts with only the fields needed for a normal event", async () => {
    render(<CommandView />);

    fireEvent.click(screen.getByRole("button", { name: "New event" }));

    expect(screen.getByPlaceholderText("Add title")).toBeTruthy();
    expect(screen.getByPlaceholderText("Optional — name@company.com")).toBeTruthy();
    expect(screen.getByText("Press Enter to create it.")).toBeTruthy();
    expect(screen.getByText("Google Meet will be added")).toBeTruthy();
    expect(screen.queryByText("REPEAT")).toBeNull();
    expect(screen.queryByText("LOCATION")).toBeNull();
    expect(screen.queryByLabelText("Availability")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "More options" }));

    expect(screen.getByText("REPEAT")).toBeTruthy();
    expect(screen.getByText("LOCATION")).toBeTruthy();
    expect(screen.getByLabelText("Availability")).toBeTruthy();
  });

  it("creates the event when Enter is pressed in the title", async () => {
    render(<CommandView />);
    fireEvent.click(screen.getByRole("button", { name: "New event" }));

    const title = screen.getByPlaceholderText("Add title");
    fireEvent.change(title, { target: { value: "Planning session" } });
    fireEvent.keyDown(title, { key: "Enter" });

    await waitFor(() => {
      const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/calendar/events" &&
          (init as RequestInit | undefined)?.method === "POST"
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({
        summary: "Planning session",
        meetingProvider: "google-meet",
        addGoogleMeet: true,
      });
    });
  });
});


it("keeps the selected date's result when an earlier calendar request finishes late", async () => {
  const pending: Array<{ resolve: (response: Response) => void; signal?: AbortSignal | null }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith("/api/calendar/events?")) return new Promise<Response>((resolve) => pending.push({ resolve, signal: init?.signal }));
    return jsonResponse({});
  }));
  render(<CommandView />);
  await waitFor(() => expect(pending).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].signal?.aborted).toBe(true);
  await act(async () => { pending[1].resolve(jsonResponse([])); });
  expect(screen.getByText("0 events in this day")).toBeTruthy();
  await act(async () => { pending[0].resolve(jsonResponse([createdEvent])); });
  expect(screen.getByText("0 events in this day")).toBeTruthy();
});
