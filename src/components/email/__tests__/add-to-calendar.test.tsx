/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AddToCalendar } from "../add-to-calendar";

/* Add to calendar on an open email: one tap puts the email's event on the
   calendar, and a notice says what was added and when, with Undo. */

const added = {
  status: "added",
  event: {
    id: "evt-1",
    title: "Grupo 21: Bootcamp",
    when: "Wed, Nov 4 · 7:30–8:30 AM EST",
    htmlLink: "https://www.google.com/calendar/event?eid=evt-1",
  },
};

let calls: Array<{ url: string; method: string }>;
let replies: Response[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  calls = [];
  replies = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    const reply = replies.shift();
    if (!reply) throw new Error(`No reply set for ${url}`);
    return reply;
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Add to calendar", () => {
  it("adds the email's event in one tap and says what was added and when", async () => {
    replies.push(json(added, 201));
    render(<AddToCalendar messageId="19a2b3c4" place="toolbar" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));

    expect(screen.getByRole("button", { name: "Adding to calendar" }).hasAttribute("disabled")).toBe(true);
    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("Added to your calendar");
    expect(notice.textContent).toContain("Grupo 21: Bootcamp");
    expect(notice.textContent).toContain("Wed, Nov 4 · 7:30–8:30 AM EST");
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(added.event.htmlLink);
    expect(calls).toEqual([{ url: "/api/email/19a2b3c4/calendar", method: "POST" }]);
    expect(screen.getByRole("button", { name: "Add to calendar" }).hasAttribute("disabled")).toBe(false);
  });

  it("takes the event back off the calendar with Undo", async () => {
    replies.push(json(added, 201), json({ ok: true, id: "evt-1" }));
    render(<AddToCalendar messageId="19a2b3c4" place="phone" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Removed from your calendar"));
    expect(calls[1]).toEqual({ url: "/api/calendar/events/evt-1", method: "DELETE" });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("says when the event is already on the calendar, with no Undo to remove it", async () => {
    replies.push(json({ ...added, status: "exists" }));
    render(<AddToCalendar messageId="19a2b3c4" place="toolbar" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("Already on your calendar");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open" })).toBeTruthy();
  });

  it("shows why nothing was added, until it's closed", async () => {
    replies.push(json({ error: "Motion couldn't find a date and time in this email.", code: "no_event" }, 422));
    render(<AddToCalendar messageId="19a2b3c4" place="toolbar" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Motion couldn't find a date and time in this email.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says to delete the event in the calendar when Undo can't", async () => {
    replies.push(json(added, 201), json({ error: "Failed to delete calendar event" }, 500));
    render(<AddToCalendar messageId="19a2b3c4" place="toolbar" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Motion couldn't take “Grupo 21: Bootcamp” off your calendar. Delete it in your calendar instead.",
    );
  });

  it("puts a problem away by itself too, given longer to be read", async () => {
    vi.useFakeTimers();
    replies.push(json({ error: "Motion couldn't find a date and time in this email.", code: "no_event" }, 422));
    render(<AddToCalendar messageId="19a2b3c4" place="toolbar" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(screen.getByRole("alert")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(18_000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("puts the added notice away by itself after a while", async () => {
    vi.useFakeTimers();
    replies.push(json(added, 201));
    render(<AddToCalendar messageId="19a2b3c4" place="toolbar" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("status")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stops waiting after a minute and says to check the calendar before trying again", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) =>
      new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))),
    ));
    render(<AddToCalendar messageId="19a2b3c4" place="toolbar" />);

    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(screen.getByRole("alert").textContent).toContain("Check your calendar before trying again");
    expect(screen.getByRole("button", { name: "Add to calendar" }).hasAttribute("disabled")).toBe(false);
  });
});
