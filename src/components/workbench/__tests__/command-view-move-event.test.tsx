/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CommandView } from "../command-view";
import type { CalendarEvent } from "@/lib/types";

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

/** Today at a local time, the way Google hands times back. */
function at(hour: number, minute = 0): string {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, minute).toISOString();
}

// The day view draws 7 AM at the top and 72px an hour, so 10 AM sits at 216px
// and 324px further down is 4½ hours later: 2:30 PM.
const checkIn: CalendarEvent = {
  id: "evt-1",
  summary: "Weekly check-in",
  start: at(10),
  end: at(11),
  attendees: [],
  isAllDay: false,
};
const FOUR_AND_A_HALF_HOURS = 324;

// The one event on the calendar; a test can swap in another before rendering.
let shown: CalendarEvent;
let failUndo = false;
// How long each next PATCH takes to answer, in turn.
let patchDelays: number[] = [];

function touch(clientY: number) {
  return { pointerType: "touch", pointerId: 1, isPrimary: true, button: 0, clientX: 120, clientY };
}

function mouse(clientY: number) {
  return { pointerType: "mouse", pointerId: 1, isPrimary: true, button: 0, clientX: 120, clientY };
}

function patchCalls() {
  const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url) === `/api/calendar/events/${shown.id}` && (init as RequestInit | undefined)?.method === "PATCH"
  );
}

function patchBody(index: number) {
  return JSON.parse(String((patchCalls()[index][1] as RequestInit).body));
}

async function eventCard() {
  return screen.findByRole("button", { name: new RegExp(shown.summary) });
}

beforeEach(() => {
  shown = checkIn;
  failUndo = false;
  patchDelays = [];
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/settings") return jsonResponse({ zoom: [], google_maps: [] });
      if (url.startsWith("/api/calendar/day")) {
        return jsonResponse({ date: "", dateLabel: "", timeZone: "America/New_York", events: [], openWindows: [] });
      }
      if (url.startsWith("/api/calendar/events?")) return jsonResponse([shown]);
      if (url === `/api/calendar/events/${shown.id}` && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Partial<CalendarEvent>;
        const delay = patchDelays.shift() ?? 0;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        if (failUndo && body.start === shown.start) return jsonResponse({ error: "Google said no" }, false);
        return jsonResponse({ ...shown, ...body });
      }
      if (url === `/api/calendar/events/${shown.id}`) return jsonResponse(shown);
      throw new Error(`unexpected fetch ${url}`);
    })
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("moving a calendar event on a touch screen", () => {
  it("lets a swipe that starts on an event scroll the day instead of moving it", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    // Nothing holds the page still, so the browser is free to scroll...
    expect(fireEvent.touchMove(card)).toBe(true);
    fireEvent.pointerMove(document, touch(340));
    fireEvent.pointerMove(document, touch(420));
    // ...and it takes the gesture over to scroll, which cancels the pointer.
    fireEvent.pointerCancel(document, touch(420));
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    expect(patchCalls()).toHaveLength(0);
    expect(card.style.top).toBe("216px");
  });

  it("lifts an event held for half a second, then moves it where it's let go", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    expect(card.className).not.toContain("is-dragging");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(card.className).toContain("is-dragging");
    // While it's lifted, the finger moves the event, not the page.
    expect(fireEvent.touchMove(card)).toBe(false);

    fireEvent.pointerMove(document, touch(300 + FOUR_AND_A_HALF_HOURS));
    fireEvent.pointerUp(document, touch(300 + FOUR_AND_A_HALF_HOURS));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    expect(patchBody(0)).toEqual({ start: at(14, 30), end: at(15, 30) });
    expect((await screen.findByRole("status")).textContent).toContain("Moved “Weekly check-in” to 2:30 PM");
  });

  it("moves nothing when the phone interrupts a held event", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.pointerMove(document, touch(420));
    fireEvent.pointerCancel(document, touch(420));
    await act(async () => {});

    expect(patchCalls()).toHaveLength(0);
    expect(card.style.top).toBe("216px");
    expect(card.className).not.toContain("is-dragging");
  });

  it("still opens an event on a tap", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    fireEvent.pointerUp(document, touch(300));
    fireEvent.click(card);

    expect(await screen.findByText("EVENT DETAILS")).toBeTruthy();
  });

  it("opens an event tapped after a touch move, which sends no click of its own", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.pointerMove(document, touch(300 + FOUR_AND_A_HALF_HOURS));
    fireEvent.pointerUp(document, touch(300 + FOUR_AND_A_HALF_HOURS));
    await waitFor(() => expect(patchCalls()).toHaveLength(1));

    fireEvent.pointerDown(card, touch(624));
    fireEvent.pointerUp(document, touch(624));
    fireEvent.click(card);

    expect(await screen.findByText("EVENT DETAILS")).toBeTruthy();
  });

  it("never lifts an event once a swipe has gone past the slop, even if the browser doesn't cancel it", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    fireEvent.pointerMove(document, touch(320));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(card.className).not.toContain("is-dragging");
    fireEvent.pointerMove(document, touch(400));
    fireEvent.pointerUp(document, touch(400));
    await act(async () => {});

    expect(patchCalls()).toHaveLength(0);
    expect(card.style.top).toBe("216px");
  });

  it("doesn't open an event that was held and let go", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.pointerUp(document, touch(300));
    fireEvent.click(card);
    await act(async () => {});

    expect(screen.queryByText("EVENT DETAILS")).toBeNull();
  });

  it.each([
    ["starts off the quarter hour", { id: "odd", summary: "Odd start", start: at(10, 10), end: at(10, 40) }],
    ["runs past the end of the day", { id: "late", summary: "Late dinner", start: at(20, 30), end: at(22) }],
    ["starts before the day's first hour", { id: "early", summary: "Gym", start: at(6, 30), end: at(7, 30) }],
  ])("leaves an event that %s where it was when it's held and let go with a wobble", async (_, times) => {
    shown = { ...times, attendees: [], isAllDay: false };
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, touch(300));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    // A resting finger wobbles a pixel before it lifts off.
    fireEvent.pointerMove(document, touch(301));
    fireEvent.pointerUp(document, touch(301));
    await act(async () => {});

    expect(patchCalls()).toHaveLength(0);
  });

  it("moves an event by what the finger does after it lifts, not by its drift while resting", async () => {
    render(<CommandView />);
    fireEvent.click(await screen.findByRole("button", { name: "Week" }));
    const card = await eventCard();

    // The week view draws 48px an hour. The finger drifts 7px while it rests,
    // then drags exactly an hour.
    fireEvent.pointerDown(card, touch(300));
    fireEvent.pointerMove(document, touch(307));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.pointerMove(document, touch(307 + 48));
    fireEvent.pointerUp(document, touch(307 + 48));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    expect(patchBody(0)).toEqual({ start: at(11), end: at(12) });
  });
});

describe("moving a calendar event with a mouse", () => {
  it("drags right away and offers Undo, which puts the event back", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, mouse(300));
    fireEvent.pointerMove(document, mouse(300 + FOUR_AND_A_HALF_HOURS));
    fireEvent.pointerUp(document, mouse(300 + FOUR_AND_A_HALF_HOURS));
    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    expect(patchBody(0)).toEqual({ start: at(14, 30), end: at(15, 30) });

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => expect(patchCalls()).toHaveLength(2));
    expect(patchBody(1)).toEqual({ start: at(10), end: at(11) });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(card.style.top).toBe("216px");
  });

  it("neither saves nor offers Undo when an event is dropped back where it was", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, mouse(300));
    fireEvent.pointerMove(document, mouse(306));
    fireEvent.pointerUp(document, mouse(306));
    await act(async () => {});

    expect(patchCalls()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("moves an event that starts off the quarter hour by whole quarter hours", async () => {
    shown = { id: "odd", summary: "Odd start", start: at(10, 10), end: at(10, 40), attendees: [], isAllDay: false };
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, mouse(300));
    fireEvent.pointerMove(document, mouse(300 + 72));
    fireEvent.pointerUp(document, mouse(300 + 72));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    expect(patchBody(0)).toEqual({ start: at(11, 10), end: at(11, 40) });
  });

  it("keeps a newer move when an Undo answers late", async () => {
    render(<CommandView />);
    const card = await eventCard();
    fireEvent.pointerDown(card, mouse(300));
    fireEvent.pointerMove(document, mouse(300 + 72));
    fireEvent.pointerUp(document, mouse(300 + 72));
    const undo = await screen.findByRole("button", { name: "Undo" });

    // The Undo is slow to answer, and before it does, the event (back at
    // 10:00 on screen) is dragged two hours later.
    patchDelays.push(2000);
    fireEvent.click(undo);
    fireEvent.pointerDown(card, mouse(300));
    fireEvent.pointerMove(document, mouse(300 + 144));
    fireEvent.pointerUp(document, mouse(300 + 144));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("to 12:00 PM"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    expect(screen.getByRole("status").textContent).toContain("Moved “Weekly check-in” to 12:00 PM");
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(card.style.top).toBe("360px");
  });

  it("takes the Undo offer away after a few seconds", async () => {
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, mouse(300));
    fireEvent.pointerMove(document, mouse(300 + FOUR_AND_A_HALF_HOURS));
    fireEvent.pointerUp(document, mouse(300 + FOUR_AND_A_HALF_HOURS));
    await screen.findByRole("button", { name: "Undo" });

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });

    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("says so when Undo can't put the event back", async () => {
    failUndo = true;
    render(<CommandView />);
    const card = await eventCard();

    fireEvent.pointerDown(card, mouse(300));
    fireEvent.pointerMove(document, mouse(300 + FOUR_AND_A_HALF_HOURS));
    fireEvent.pointerUp(document, mouse(300 + FOUR_AND_A_HALF_HOURS));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't move “Weekly check-in” back");
  });
});
