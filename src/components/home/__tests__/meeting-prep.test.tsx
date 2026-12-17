/** @vitest-environment jsdom */
import { Activity, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ScheduleItem } from "@/lib/home/day-schedule";
import { MeetingPrep } from "../meeting-prep";

/* The panel Prepare opens under the schedule: the CRM's prep notes for one meeting. The CRM's
   answers are faked at fetch, so the real crmApi decides GET or POST. Nothing here reaches the
   server, and with it the model that writes the notes. */

// 10:00 AM in New York, which is 14:00 UTC: the CRM keeps the instant, the briefing keeps the offset.
const planning: ScheduleItem = {
  id: "ev1", title: "Planning meeting", time: "10:00 AM", startIso: "2026-10-21T10:00:00-04:00",
  endIso: "2026-10-21T10:30:00-04:00", minutes: 30, attendees: ["Kevin Lin", "Sam Rivera"],
};
const proposal: ScheduleItem = {
  id: "ev2", title: "Proposal work", time: "1:00 PM", startIso: "2026-10-21T13:00:00-04:00",
  endIso: "2026-10-21T13:45:00-04:00", minutes: 45, attendees: [],
};

/** The CRM's row for the planning meeting, as GET /api/crm/meetings lists it. */
const crmRow = (over: Record<string, unknown> = {}) => ({
  id: "m1", google_event_id: "ev1", title: "Planning meeting", starts_at: "2026-10-21T14:00:00.000Z",
  ends_at: "2026-10-21T14:30:00.000Z", prep_summary: null, prep_at: null, ...over,
});

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

// What the fake CRM answers. A test swaps one to change an answer, or to hold it back.
const crm = {
  list: vi.fn<() => Promise<Response>>(),
  prep: vi.fn<(meetingId: string) => Promise<Response>>(),
};
/** Every request, in order, as the CRM saw it. */
let calls: Array<{ path: string; method: string; body: unknown; signal: AbortSignal | null | undefined }>;
const paths = () => calls.map((call) => call.path);
// The real fetch rejects a request whose signal is aborted. By default the fake ignores the signal, so a
// late answer still lands and the panel has to turn it away itself.
let rejectsWhenAborted: boolean;

const handlers = { onClose: vi.fn(), onOpenCalendar: vi.fn() };
const show = (item: ScheduleItem = planning) => render(<MeetingPrep item={item} {...handlers} />);
const panel = () => screen.getByRole("region", { name: "Meeting notes" });

beforeEach(() => {
  calls = [];
  rejectsWhenAborted = false;
  for (const fn of Object.values(handlers)) fn.mockReset();
  crm.list.mockReset().mockImplementation(async () => reply([crmRow()]));
  crm.prep.mockReset().mockImplementation(async () => reply({ summary: "Kevin wants pricing" }));
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    const path = url.replace("/api/crm/", "");
    calls.push({ path, method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.parse(String(init.body)), signal: init.signal });
    const [, id] = path.match(/^meetings\/([^/]+)\/prep$/) ?? [];
    const answer = id ? crm.prep(id) : crm.list();
    const { signal } = init;
    if (!rejectsWhenAborted || !signal) return answer;
    return new Promise<Response>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      answer.then(resolve, reject);
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Meeting notes", () => {
  it("shows the CRM notes for the meeting", async () => {
    show();
    // The meeting heads the panel while its notes are on the way, and a screen reader is told they are.
    expect(screen.getByRole("heading", { level: 2, name: "Planning meeting" })).toBeTruthy();
    expect(screen.getByText("Getting your notes…")).toBeTruthy();
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-busy")).toBe("true");

    expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
    expect(screen.queryByText("Getting your notes…")).toBeNull();
    expect(status.getAttribute("aria-busy")).toBe("false");
    expect(calls).toMatchObject([
      { path: "meetings", method: "GET", body: undefined },
      { path: "meetings/m1/prep", method: "POST", body: {} },
    ]);
  });

  it("keeps the notes' own line breaks", async () => {
    const notes = "Context\n\n- Kevin wants pricing\n- Sam is reviewing the schedule";
    crm.prep.mockImplementation(async () => reply({ summary: notes }));
    const { container } = show();
    await screen.findByText(/Kevin wants pricing/);
    // One paragraph with the text untouched. home.css gives it white-space: pre-wrap (pinned in home-styles.test.ts).
    const paragraph = container.querySelector(".prep-summary");
    expect(paragraph?.tagName).toBe("P");
    expect(paragraph?.textContent).toBe(notes);
  });

  it("shows notes as text, never as markup", async () => {
    crm.prep.mockImplementation(async () => reply({ summary: "<b>Bold</b> <img src=x onerror=alert(1)>" }));
    const { container } = show();
    await screen.findByText(/Bold/);
    expect(container.querySelector("b, img")).toBeNull();
  });

  it("says when there are no notes", async () => {
    crm.list.mockImplementation(async () => reply([]));
    show();
    expect(await screen.findByText("Motion has no CRM notes for this meeting.")).toBeTruthy();
    // No meeting to prepare for: no notes are asked for, and trying again would change nothing.
    expect(paths()).toEqual(["meetings"]);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open in Calendar" }));
    expect(handlers.onOpenCalendar).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  describe("finding the CRM's meeting", () => {
    it("takes the one with Google's event id before any other", async () => {
      // A twin at the same time with the same title comes first, and still loses to the id.
      crm.list.mockImplementation(async () => reply([
        crmRow({ id: "twin", google_event_id: "other" }),
        crmRow({ id: "m1", title: "Renamed in the CRM", starts_at: "2026-10-21T15:00:00.000Z" }),
      ]));
      show();
      await screen.findByText("Kevin wants pricing");
      expect(paths()).toEqual(["meetings", "meetings/m1/prep"]);
    });

    it("falls back to the same start and title, comparing the instant and not the text", async () => {
      // A briefing id can be made up or disambiguated, so it may not be Google's.
      crm.list.mockImplementation(async () => reply([crmRow({ id: "m9", google_event_id: "something-else" })]));
      show({ ...planning, id: "missing-id-0" });
      await screen.findByText("Kevin wants pricing");
      expect(paths()).toEqual(["meetings", "meetings/m9/prep"]);
    });

    it("won't take a meeting that shares only its title, or only its start", async () => {
      crm.list.mockImplementation(async () => reply([
        crmRow({ id: "later", google_event_id: "a", starts_at: "2026-10-21T15:00:00.000Z" }),
        crmRow({ id: "other", google_event_id: "b", title: "Budget review" }),
      ]));
      show({ ...planning, id: "missing-id-0" });
      expect(await screen.findByText("Motion has no CRM notes for this meeting.")).toBeTruthy();
      expect(paths()).toEqual(["meetings"]);
    });

    it("has no fallback match for a start it can't read", async () => {
      // NaN is never the same instant as another NaN.
      crm.list.mockImplementation(async () => reply([crmRow({ google_event_id: "x", starts_at: "not a date" })]));
      show({ ...planning, id: "missing-id-0", startIso: "also not a date" });
      expect(await screen.findByText("Motion has no CRM notes for this meeting.")).toBeTruthy();
    });
  });

  describe("when the notes can't be shown", () => {
    it("offers Try again when the notes changed", async () => {
      crm.prep.mockImplementationOnce(async () => reply({ stale: true }));
      show();
      expect(await screen.findByText("Your notes changed while Motion was preparing.")).toBeTruthy();
      expect(screen.queryByText("Kevin wants pricing")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      // It shows it is trying, and asks only for the notes: the meeting is already found.
      expect(screen.getByText("Getting your notes…")).toBeTruthy();
      expect(screen.queryByText("Your notes changed while Motion was preparing.")).toBeNull();
      expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
      expect(paths()).toEqual(["meetings", "meetings/m1/prep", "meetings/m1/prep"]);
      expect(calls[2]).toMatchObject({ method: "POST", body: {} });
    });

    it("offers Try again when the notes couldn't load, and asks for the notes alone", async () => {
      crm.prep.mockImplementationOnce(async () => reply({ error: "The model is busy" }, 502));
      show();
      expect(await screen.findByText("Couldn't load meeting notes.")).toBeTruthy();
      // The panel says it in its own words.
      expect(screen.queryByText(/model is busy/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
      expect(paths()).toEqual(["meetings", "meetings/m1/prep", "meetings/m1/prep"]);
    });

    it("asks for the meeting again when it was the list that failed", async () => {
      crm.list.mockImplementationOnce(async () => reply({ error: "Unavailable" }, 500));
      show();
      expect(await screen.findByText("Couldn't load meeting notes.")).toBeTruthy();
      expect(paths()).toEqual(["meetings"]);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
      expect(paths()).toEqual(["meetings", "meetings", "meetings/m1/prep"]);
    });

    it("keeps focus in the panel when Try again takes its button away", async () => {
      crm.prep.mockImplementationOnce(async () => reply({ stale: true }));
      show();
      const retry = await screen.findByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      expect(retry.isConnected).toBe(false);
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Planning meeting" }));
      await screen.findByText("Kevin wants pricing");
    });

    it("can fail, then be tried again, more than once", async () => {
      crm.prep.mockImplementationOnce(async () => reply({ stale: true }));
      crm.prep.mockImplementationOnce(async () => reply({ error: "Unavailable" }, 500));
      show();
      await screen.findByText("Your notes changed while Motion was preparing.");
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText("Couldn't load meeting notes.");
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
    });

    it.each([
      ["a network failure", () => crm.list.mockRejectedValueOnce(new TypeError("Failed to fetch"))],
      ["a meetings reply that isn't a list", () => crm.list.mockImplementationOnce(async () => reply({ meetings: [] }))],
      ["a reply with no notes in it", () => crm.prep.mockImplementationOnce(async () => reply({}))],
      ["notes that are only blank", () => crm.prep.mockImplementationOnce(async () => reply({ summary: "  \n " }))],
    ])("reads %s as a failure, never as an empty panel", async (_, fail) => {
      fail();
      show();
      expect(await screen.findByText("Couldn't load meeting notes.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });
  });

  describe("a meeting the panel no longer shows", () => {
    it("ignores a late answer after Prepare was pressed for another meeting", async () => {
      const slow = deferred<Response>();
      crm.list.mockImplementationOnce(() => slow.promise);
      const { rerender } = show();
      crm.list.mockImplementationOnce(async () => reply([crmRow({ id: "m2", google_event_id: "ev2", title: "Proposal work", starts_at: "2026-10-21T17:00:00.000Z" })]));
      crm.prep.mockImplementation(async (id) => reply({ summary: id === "m2" ? "Priya wants a quote" : "Kevin wants pricing" }));
      rerender(<MeetingPrep item={proposal} {...handlers} />);
      expect(await screen.findByText("Priya wants a quote")).toBeTruthy();

      // The first list lands now, long after it stopped mattering, and leads nowhere.
      await act(async () => { slow.resolve(reply([crmRow()])); });
      expect(screen.getByRole("heading", { name: "Proposal work" })).toBeTruthy();
      expect(screen.getByText("Priya wants a quote")).toBeTruthy();
      expect(screen.queryByText("Kevin wants pricing")).toBeNull();
      expect(paths()).not.toContain("meetings/m1/prep");
    });

    it("ignores notes that land after Prepare was pressed for another meeting", async () => {
      const slow = deferred<Response>();
      crm.prep.mockImplementationOnce(() => slow.promise);
      const { rerender } = show();
      await waitFor(() => expect(paths()).toContain("meetings/m1/prep"));
      crm.list.mockImplementationOnce(async () => reply([crmRow({ id: "m2", google_event_id: "ev2", title: "Proposal work", starts_at: "2026-10-21T17:00:00.000Z" })]));
      crm.prep.mockImplementation(async () => reply({ summary: "Priya wants a quote" }));
      rerender(<MeetingPrep item={proposal} {...handlers} />);
      expect(await screen.findByText("Priya wants a quote")).toBeTruthy();

      await act(async () => { slow.resolve(reply({ summary: "Kevin wants pricing" })); });
      expect(screen.getByText("Priya wants a quote")).toBeTruthy();
      expect(screen.queryByText("Kevin wants pricing")).toBeNull();
    });

    it("shows nothing from the last meeting while the next one's notes load", async () => {
      const { rerender } = show();
      await screen.findByText("Kevin wants pricing");
      const slow = deferred<Response>();
      crm.list.mockImplementationOnce(() => slow.promise);
      rerender(<MeetingPrep item={proposal} {...handlers} />);
      expect(screen.getByRole("heading", { name: "Proposal work" })).toBeTruthy();
      expect(screen.getByText("Getting your notes…")).toBeTruthy();
      expect(screen.queryByText("Kevin wants pricing")).toBeNull();
    });

    it("drops its requests when the panel closes", async () => {
      const slow = deferred<Response>();
      crm.list.mockImplementationOnce(() => slow.promise);
      const { unmount } = show();
      const signal = calls[0].signal;
      expect(signal?.aborted).toBe(false);

      unmount();
      expect(signal?.aborted).toBe(true);
      // Even a transport that ignores the signal gets no further: a list that lands now asks for no notes.
      await act(async () => { slow.resolve(reply([crmRow()])); });
      expect(paths()).toEqual(["meetings"]);
    });

    it("doesn't read a request it dropped as a failure", async () => {
      // In development React runs the effect twice, dropping the first request, which the real fetch rejects.
      rejectsWhenAborted = true;
      const second = deferred<Response>();
      crm.list.mockImplementationOnce(() => new Promise<Response>(() => {}));
      crm.list.mockImplementationOnce(() => second.promise);
      render(<StrictMode><MeetingPrep item={planning} {...handlers} /></StrictMode>);
      expect(calls.map((call) => call.signal?.aborted)).toEqual([true, false]);

      await act(async () => {});
      expect(screen.queryByText("Couldn't load meeting notes.")).toBeNull();
      expect(screen.getByText("Getting your notes…")).toBeTruthy();
      await act(async () => { second.resolve(reply([crmRow()])); });
      expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
      expect(paths()).toEqual(["meetings", "meetings", "meetings/m1/prep"]);
    });

    // The shell keeps Home mounted but hidden while another screen is up, and runs its effects again on return.
    describe("when the page it is on is hidden and shown again", () => {
      const page = (mode: "visible" | "hidden") => (
        <div>
          <button type="button">Elsewhere</button>
          <Activity mode={mode}><MeetingPrep item={planning} {...handlers} /></Activity>
        </div>
      );

      it("keeps its notes, asks for nothing and takes no focus", async () => {
        const { rerender } = render(page("visible"));
        await screen.findByText("Kevin wants pricing");
        const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
        elsewhere.focus();

        rerender(page("hidden"));
        rerender(page("visible"));
        expect(screen.getByText("Kevin wants pricing")).toBeTruthy();
        expect(paths()).toEqual(["meetings", "meetings/m1/prep"]);
        expect(document.activeElement).toBe(elsewhere);
      });

      it("asks again if it was hidden before the notes came", async () => {
        const slow = deferred<Response>();
        crm.list.mockImplementationOnce(() => slow.promise);
        const { rerender } = render(page("visible"));
        const dropped = calls[0].signal;

        rerender(page("hidden"));
        expect(dropped?.aborted).toBe(true);
        rerender(page("visible"));
        expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
        expect(paths()).toEqual(["meetings", "meetings", "meetings/m1/prep"]);

        // The first request lands late, to nobody.
        await act(async () => { slow.resolve(reply([crmRow({ id: "other" })])); });
        expect(paths()).toEqual(["meetings", "meetings", "meetings/m1/prep"]);
        expect(screen.getByText("Kevin wants pricing")).toBeTruthy();
      });

      it("turns away notes that land while it is hidden, and asks again on return", async () => {
        const slow = deferred<Response>();
        crm.prep.mockImplementationOnce(() => slow.promise);
        const { rerender } = render(page("visible"));
        await waitFor(() => expect(paths()).toContain("meetings/m1/prep"));

        // Hiding drops the panel's work but not the notes request, which the server finishes and keeps.
        rerender(page("hidden"));
        expect(calls[1].signal).toBeUndefined();
        await act(async () => { slow.resolve(reply({ summary: "Written while hidden" })); });
        // Its answer is not the panel's any more: not shown, and not read as a failure.
        expect(screen.queryByText("Written while hidden")).toBeNull();
        expect(screen.queryByText("Couldn't load meeting notes.")).toBeNull();

        rerender(page("visible"));
        expect(await screen.findByText("Kevin wants pricing")).toBeTruthy();
        expect(screen.queryByText("Written while hidden")).toBeNull();
        expect(paths()).toEqual(["meetings", "meetings/m1/prep", "meetings/m1/prep"]);
      });

      it("leaves a failure it already showed as it was", async () => {
        crm.prep.mockImplementationOnce(async () => reply({ error: "Unavailable" }, 500));
        const { rerender } = render(page("visible"));
        await screen.findByText("Couldn't load meeting notes.");

        rerender(page("hidden"));
        rerender(page("visible"));
        expect(screen.getByText("Couldn't load meeting notes.")).toBeTruthy();
        expect(paths()).toEqual(["meetings", "meetings/m1/prep"]);
      });
    });

    // The server keeps the notes once they are written, so a request cut off by leaving Home would be written for nothing.
    it("leaves the notes request running when the panel closes mid-way", async () => {
      // The real fetch rejects a request whose signal fires, so a request given one would not get its answer.
      rejectsWhenAborted = true;
      const slow = deferred<Response>();
      const answer = reply({ summary: "Kevin wants pricing" });
      const read = vi.spyOn(answer, "json");
      crm.prep.mockImplementationOnce(() => slow.promise);
      const { unmount } = show();
      await waitFor(() => expect(paths()).toContain("meetings/m1/prep"));
      // The list is dropped with the panel; the notes request carries no signal, so nothing can drop it.
      expect(calls[0].signal?.aborted).toBe(false);
      expect(calls[1].signal).toBeUndefined();

      unmount();
      expect(calls[0].signal?.aborted).toBe(true);
      await act(async () => { slow.resolve(answer); });
      // It was answered and read, and nobody is left to show it to.
      expect(read).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Kevin wants pricing")).toBeNull();
    });
  });

  describe("closing", () => {
    it("moves focus into the panel when it opens", () => {
      show();
      expect(panel().contains(document.activeElement)).toBe(true);
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Planning meeting" }));
    });

    it("moves focus into the panel for the next meeting too", async () => {
      const { rerender } = show();
      await screen.findByText("Kevin wants pricing");
      screen.getByRole("button", { name: "Close meeting notes" }).focus();
      rerender(<MeetingPrep item={proposal} {...handlers} />);
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Proposal work" }));
    });

    it("closes with its close button, while loading and after", async () => {
      show();
      fireEvent.click(screen.getByRole("button", { name: "Close meeting notes" }));
      expect(handlers.onClose).toHaveBeenCalledTimes(1);

      await screen.findByText("Kevin wants pricing");
      fireEvent.click(screen.getByRole("button", { name: "Close meeting notes" }));
      expect(handlers.onClose).toHaveBeenCalledTimes(2);
    });

    it("closes on Escape pressed anywhere in the panel", async () => {
      crm.prep.mockImplementationOnce(async () => reply({ stale: true }));
      show();
      // From the heading, where focus starts.
      fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
      expect(handlers.onClose).toHaveBeenCalledTimes(1);

      // From a button inside it.
      fireEvent.keyDown(await screen.findByRole("button", { name: "Try again" }), { key: "Escape" });
      expect(handlers.onClose).toHaveBeenCalledTimes(2);
    });

    it("leaves an Escape meant for something else on the page alone", () => {
      show();
      fireEvent.keyDown(document.body, { key: "Escape" });
      fireEvent.keyDown(panel(), { key: "Enter" });
      expect(handlers.onClose).not.toHaveBeenCalled();
    });
  });
});
