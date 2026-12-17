/** @vitest-environment jsdom */
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Hold } from "@/lib/types";
import { HoldBox } from "../hold-box";

/* The box Review hold opens over Home: the hold's own times with Confirm and Release, the Holds screen's picker, or a
   line saying why there is nothing to decide. Every request is faked at fetch: confirming a real hold sends a calendar
   invitation, and releasing one deletes calendar events. */

const crm = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("@/components/crm/CrmProvider", () => ({ useCrm: () => crm }));

// The clock stands still, so the hold always has an hour left: "Expires in 1h", and Release declines it.
const NOW = Date.parse("2026-07-27T13:00:00.000Z");

const proposedTimes = [
  { start: "2026-07-28T14:00:00.000Z", end: "2026-07-28T14:30:00.000Z", google_event_id: "event-1" },
  { start: "2026-07-29T15:00:00.000Z", end: "2026-07-29T15:30:00.000Z", google_event_id: "event-2" },
  { start: "2026-07-30T16:00:00.000Z", end: "2026-07-30T16:30:00.000Z", google_event_id: "event-3" },
];

// The Holds screen's three-time hold, as GET /api/holds/hold-1 answers it.
const hold: Hold = {
  id: "hold-1",
  prospect_name: "Jane",
  prospect_email: "jane@example.com",
  proposed_times: proposedTimes,
  status: "pending",
  confirmed_time: null,
  google_event_ids: ["event-1", "event-2", "event-3"],
  outreach_channel: "email",
  message_draft: "Three proposed times",
  expires_at: new Date(NOW + 3_600_000).toISOString(),
  created_at: "2026-07-27T12:00:00.000Z",
  updated_at: "2026-07-27T12:00:00.000Z",
};

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((r) => { resolve = r; });
  return { promise, resolve };
}

// What the server answers. A test swaps one to change the answer, or to hold it back.
const server = {
  reconcile: vi.fn<() => Promise<Response>>(),
  get: vi.fn<(id: string) => Promise<Response>>(),
  patch: vi.fn<(id: string, body: unknown) => Promise<Response>>(),
};
// Every request the box made, in order. The body of a PATCH is kept as sent.
let requests: Array<{ method: string; url: string; body?: string }>;
let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
const handlers = { onClose: vi.fn(), onChanged: vi.fn(), onOpenHolds: vi.fn() };
const show = (holdId = "hold-1") => render(<HoldBox holdId={holdId} {...handlers} />);
/**
 * Home's side of it: a button that opens the box, and the box taking itself away when it asks to close. `refocus` is
 * Home putting focus back on that button as it closes the box. "Earlier" is something else that can have focus first.
 */
function Owner({ refocus = false }: { refocus?: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button type="button">Earlier</button>
      <button type="button" ref={button} onClick={() => setOpen(true)}>Review hold</button>
      {open && (
        <HoldBox
          holdId="hold-1"
          {...handlers}
          onClose={() => {
            handlers.onClose();
            setOpen(false);
            if (refocus) button.current?.focus();
          }}
        />
      )}
    </>
  );
}
const pause = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const radios = () => screen.queryAllByRole("radio") as HTMLInputElement[];
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const patches = () => requests.filter((request) => request.method === "PATCH");
/** Waits for the hold's times, and for focus to have moved onto the box's title, which it does on an animation frame. */
async function settledOnTitle() {
  await waitFor(() => expect(radios()).toHaveLength(3));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Hold for Jane" })));
}

beforeEach(() => {
  // Only the clock is faked: the box's own waiting runs on real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const fn of [...Object.values(handlers), crm.notify]) fn.mockReset();
  server.reconcile.mockReset().mockImplementation(async () => reply({ adopted: 0 }));
  server.get.mockReset().mockImplementation(async (id) => (id === "hold-1" ? reply(hold) : reply({ error: "Hold not found" }, 404)));
  server.patch.mockReset().mockImplementation(async () => reply({ ...hold, status: "confirmed" }));
  requests = [];
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requests.push({ method, url, ...(init?.body ? { body: String(init.body) } : {}) });
    if (url === "/api/holds/reconcile" && method === "POST") return server.reconcile();
    const id = url.match(/^\/api\/holds\/([^/]+)$/)?.[1];
    if (id && method === "GET") return server.get(id);
    if (id && method === "PATCH") return server.patch(id, JSON.parse(String(init?.body)));
    return reply({ error: `Unexpected request: ${method} ${url}` }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Hold box", () => {
  it("shows the hold's times and confirms the one you pick", async () => {
    server.patch.mockImplementation(async () => reply({ confirmation: { provider: "zoom", invited: true } }));
    show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    // Nothing is ticked to begin with, so there is nothing to confirm yet.
    expect(radios().some((radio) => radio.checked)).toBe(false);
    expect(button("Confirm selected time").disabled).toBe(true);

    fireEvent.click(radios()[1]);
    fireEvent.click(button("Confirm selected time"));
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1));

    expect(patches()).toEqual([
      { method: "PATCH", url: "/api/holds/hold-1", body: '{"status":"confirmed","confirmed_time":"2026-07-29T15:00:00.000Z"}' },
    ]);
    expect(crm.notify).toHaveBeenCalledTimes(1);
    expect(crm.notify).toHaveBeenCalledWith("Invite sent to jane@example.com with a Zoom link. The other holds are released.");
    expect(handlers.onChanged).toHaveBeenCalledTimes(1);
    expect(handlers.onChanged).toHaveBeenCalledWith("hold-hold-1");
    // Home hears of the change first, then the box closes.
    expect(handlers.onChanged.mock.invocationCallOrder[0]).toBeLessThan(handlers.onClose.mock.invocationCallOrder[0]);
    expect(handlers.onOpenHolds).not.toHaveBeenCalled();
  });

  it("says the hold is confirmed when the answer doesn't say how", async () => {
    show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    fireEvent.click(radios()[0]);
    fireEvent.click(button("Confirm selected time"));
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1));
    expect(crm.notify).toHaveBeenCalledWith("Hold confirmed.");
  });

  it("releases the hold", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Release all holds" }));
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1));

    expect(patches()).toEqual([{ method: "PATCH", url: "/api/holds/hold-1", body: '{"status":"declined"}' }]);
    expect(crm.notify).toHaveBeenCalledWith("Released all calendar holds for Jane.");
    expect(handlers.onChanged).toHaveBeenCalledWith("hold-hold-1");
    expect(handlers.onChanged.mock.invocationCallOrder[0]).toBeLessThan(handlers.onClose.mock.invocationCallOrder[0]);
  });

  it("titles a pending hold with who it is for, and says when it runs out", async () => {
    show();
    const dialog = await screen.findByRole("dialog", { name: "Hold for Jane" });
    expect(screen.getByText("Expires in 1h")).toBeTruthy();
    // The expiry is said under the title, as the dialog's description.
    expect(document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Expires in 1h");
    // Home's box look keys on this.
    expect(dialog.classList.contains("motion-home-box")).toBe(true);
  });

  it("says when the hold was already confirmed", async () => {
    server.get.mockImplementation(async () => reply({ ...hold, status: "confirmed", confirmed_time: proposedTimes[1].start }));
    show();
    expect(await screen.findByRole("heading", { name: "This hold was already confirmed." })).toBeTruthy();
    expect(radios()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /^Confirm/ })).toBeNull();

    fireEvent.click(button("Open Holds"));
    expect(handlers.onOpenHolds).toHaveBeenCalledTimes(1);
  });

  it.each(["declined", "expired"])("says a %s hold was already released", async (status) => {
    server.get.mockImplementation(async () => reply({ ...hold, status }));
    show();
    expect(await screen.findByRole("heading", { name: "This hold was already released." })).toBeTruthy();
    expect(radios()).toHaveLength(0);

    fireEvent.click(button("Open Holds"));
    expect(handlers.onOpenHolds).toHaveBeenCalledTimes(1);
  });

  it("says when the hold is gone", async () => {
    server.get.mockImplementation(async () => reply({ error: "Hold not found" }, 404));
    show();
    expect(await screen.findByRole("heading", { name: "This hold isn't in your list any more." })).toBeTruthy();
    expect(radios()).toHaveLength(0);

    fireEvent.click(button("Open Holds"));
    expect(handlers.onOpenHolds).toHaveBeenCalledTimes(1);
  });

  it("says it is getting the hold while the answer is on its way", async () => {
    const pending = deferred();
    server.get.mockImplementation(() => pending.promise);
    show();
    expect(screen.getByRole("heading", { name: "Getting the hold…" })).toBeTruthy();
    // A screen reader is told the box is busy; there is nothing to decide or to leave for yet.
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
    expect(radios()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Open Holds" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    await act(async () => { pending.resolve(reply(hold)); });
    expect(await screen.findByRole("dialog", { name: "Hold for Jane" })).toBeTruthy();
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
  });

  it("checks the calendar for bookings first, and loads the hold even when that check fails", async () => {
    const check = deferred();
    server.reconcile.mockImplementationOnce(() => check.promise);
    show();
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toEqual({ method: "POST", url: "/api/holds/reconcile" });
    // The hold is asked for only once the check is done, so a meeting booked outside Motion is already counted.
    await pause(20);
    expect(requests).toHaveLength(1);

    await act(async () => { check.resolve(reply({ error: "Calendar unavailable" }, 503)); });
    expect(await screen.findByRole("dialog", { name: "Hold for Jane" })).toBeTruthy();
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual(["POST /api/holds/reconcile", "GET /api/holds/hold-1"]);

    // A check that can't be made at all is no different.
    cleanup();
    requests = [];
    server.reconcile.mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")));
    show();
    expect(await screen.findByRole("dialog", { name: "Hold for Jane" })).toBeTruthy();
  });

  describe("when the hold can't load", () => {
    it.each([
      ["the server fails", () => Promise.resolve(reply({ error: "Database unavailable" }, 503))],
      ["the answer isn't a hold", () => Promise.resolve(reply({ holds: [] }))],
      ["the answer can't be read", () => Promise.resolve(new Response("<html>Bad gateway</html>", { status: 200 }))],
      ["the connection drops", () => Promise.reject(new TypeError("Failed to fetch"))],
    ])("says so when %s, and asks again on Try again", async (_case, fail) => {
      server.get.mockImplementationOnce(fail);
      show();
      expect(await screen.findByRole("heading", { name: "Couldn't load this hold." })).toBeTruthy();
      expect(radios()).toHaveLength(0);
      // Nothing to leave for: the hold isn't known to be confirmed, released or gone.
      expect(screen.queryByRole("button", { name: "Open Holds" })).toBeNull();

      fireEvent.click(button("Try again"));
      expect(await screen.findByRole("dialog", { name: "Hold for Jane" })).toBeTruthy();
      expect(server.get).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("Couldn't load this hold.")).toBeNull();
    });
  });

  it("keeps the box open when confirming fails", async () => {
    server.patch.mockImplementation(async () => reply({ error: "That time is no longer free." }, 409));
    show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    fireEvent.click(radios()[1]);
    fireEvent.click(button("Confirm selected time"));

    expect((await screen.findByRole("alert")).textContent).toBe("That time is no longer free.");
    expect(handlers.onChanged).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(crm.notify).not.toHaveBeenCalled();
    // Free to try again, with the time still ticked.
    expect(radios().map((radio) => [radio.checked, radio.disabled])).toEqual([[false, false], [true, false], [false, false]]);
    expect(button("Confirm selected time").disabled).toBe(false);

    // A new try clears the old failure.
    server.patch.mockImplementation(async () => reply({ confirmation: { provider: "zoom", invited: true } }));
    fireEvent.click(button("Confirm selected time"));
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1));
  });

  it("keeps the box open when releasing fails", async () => {
    server.patch.mockImplementation(async () => reply({ error: "Couldn't reach Google Calendar." }, 502));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Release all holds" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't reach Google Calendar.");
    expect(handlers.onChanged).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(button("Release all holds").disabled).toBe(false);
  });

  it("locks the times and both buttons while a confirm is on its way", async () => {
    const answer = deferred();
    server.patch.mockImplementation(() => answer.promise);
    show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    fireEvent.click(radios()[2]);
    fireEvent.click(button("Confirm selected time"));

    expect(await screen.findByRole("button", { name: "Confirming…" })).toBeTruthy();
    expect(radios().every((radio) => radio.disabled)).toBe(true);
    expect(button("Release all holds").disabled).toBe(true);

    await act(async () => { answer.resolve(reply({ confirmation: { provider: "google-meet", invited: true } })); });
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1));
    expect(crm.notify).toHaveBeenCalledWith("Invite sent to jane@example.com with a Google Meet link. The other holds are released.");
  });

  // A confirm or release can't be called back once it is out. Closed early, the box let the hold be opened again and
  // decided a second time while the first was still going, so it stays until the answer lands.
  it.each([
    ["confirm", () => { fireEvent.click(radios()[1]); fireEvent.click(button("Confirm selected time")); }],
    ["release", () => fireEvent.click(button("Release all holds"))],
  ])("stays open while a %s is on its way, and closes once it has worked", async (_case, decide) => {
    const answer = deferred();
    server.patch.mockImplementation(() => answer.promise);
    show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    decide();
    await waitFor(() => expect(button("Release all holds").disabled).toBe(true));

    // Escape asks to close, and the close button is gone until the answer is in.
    fireEvent.keyDown(document.activeElement ?? screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Hold for Jane" })).toBeTruthy();
    // Nothing in it can send a second request.
    expect(radios().every((radio) => radio.disabled)).toBe(true);
    expect(screen.getByRole("button", { name: /^Confirm/ })).toHaveProperty("disabled", true);
    expect(patches()).toHaveLength(1);

    await act(async () => { answer.resolve(reply({ confirmation: { provider: "zoom", invited: true } })); });
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1));
    expect(handlers.onChanged).toHaveBeenCalledTimes(1);
  });

  // The calendar can take its time, and a request that never answers would otherwise leave a box nobody can close.
  describe("when an answer takes more than a minute", () => {
    // The box counts the minute on a timer, so every timer is faked and time moves only when a test moves it.
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const waitingLine = () => screen.queryByText("Still waiting on the calendar. You can close this box.");
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
    });

    /** Opens the box as Home does, and confirms the second time. The answer waits until the test sends it. */
    async function confirmHeldBack() {
      const answer = deferred();
      server.patch.mockImplementation(() => answer.promise);
      render(<Owner />);
      fireEvent.click(button("Review hold"));
      await settle();
      // Base UI moves focus in on an animation frame.
      await wait(50);
      fireEvent.click(radios()[1]);
      fireEvent.click(button("Confirm selected time"));
      await settle();
      return answer;
    }

    it("can be closed once a confirm has been out a minute, with the picker still locked", async () => {
      await confirmHeldBack();
      await wait(59_000);
      escape();
      await settle();
      expect(screen.getByRole("dialog", { name: "Hold for Jane" })).toBeTruthy();
      expect(handlers.onClose).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
      expect(waitingLine()).toBeNull();

      await wait(1_000);
      expect(waitingLine()).toBeTruthy();
      // The request is still out, so nothing in the box can send another.
      expect(radios().every((radio) => radio.disabled)).toBe(true);
      expect(button("Confirming…").disabled).toBe(true);
      expect(button("Release all holds").disabled).toBe(true);
      expect(button("Close")).toBeTruthy();

      escape();
      await settle();
      expect(handlers.onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(patches()).toHaveLength(1);
    });

    // The box has gone, so what came of the confirm goes to Home and to a notice, as when Home itself has gone.
    it.each([
      ["worked", () => reply({ confirmation: { provider: "zoom", invited: true } }), "Invite sent to jane@example.com with a Zoom link. The other holds are released.", 1],
      ["didn't work", () => reply({ error: "That time is no longer free." }, 409), "That time is no longer free.", 0],
    ])("tells Home when a confirm that is closed on after a minute %s", async (_case, response, notice, changes) => {
      const answer = await confirmHeldBack();
      await wait(60_000);
      escape();
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();

      await act(async () => {
        answer.resolve(response());
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(crm.notify).toHaveBeenCalledTimes(1);
      expect(crm.notify).toHaveBeenCalledWith(notice);
      expect(handlers.onChanged).toHaveBeenCalledTimes(changes);
      if (changes) expect(handlers.onChanged).toHaveBeenCalledWith("hold-hold-1");
      expect(handlers.onClose).toHaveBeenCalledTimes(1);
    });

    it("gives the buttons back when a failure lands after the minute, and the next confirm waits its own minute", async () => {
      const first = await confirmHeldBack();
      await wait(60_000);
      await act(async () => {
        first.resolve(reply({ error: "That time is no longer free." }, 409));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(waitingLine()).toBeNull();
      expect(screen.getByRole("alert").textContent).toBe("That time is no longer free.");
      expect(button("Confirm selected time").disabled).toBe(false);

      server.patch.mockImplementation(() => deferred().promise);
      fireEvent.click(button("Confirm selected time"));
      await settle();
      escape();
      await settle();
      expect(screen.getByRole("dialog", { name: "Hold for Jane" })).toBeTruthy();
      expect(handlers.onClose).not.toHaveBeenCalled();
      expect(waitingLine()).toBeNull();
    });
  });

  it("can be closed again once a failed confirm has given its buttons back", async () => {
    server.patch.mockImplementation(async () => reply({ error: "That time is no longer free." }, 409));
    show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    fireEvent.click(radios()[1]);
    fireEvent.click(button("Confirm selected time"));
    await screen.findByRole("alert");

    fireEvent.click(button("Close"));
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  // The box stays while a decision is out, but Home itself can go first, when another tab is opened. The invitation still
  // went out, so Home still hears of it; there is no box left to close.
  it("tells Home about a confirm that finishes after Home has gone", async () => {
    const answer = deferred();
    server.patch.mockImplementation(() => answer.promise);
    const view = show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    fireEvent.click(radios()[1]);
    fireEvent.click(button("Confirm selected time"));
    await screen.findByRole("button", { name: "Confirming…" });
    view.unmount();

    await act(async () => { answer.resolve(reply({ confirmation: { provider: "zoom", invited: true } })); });
    await waitFor(() => expect(handlers.onChanged).toHaveBeenCalledTimes(1));
    expect(handlers.onChanged).toHaveBeenCalledWith("hold-hold-1");
    expect(crm.notify).toHaveBeenCalledWith("Invite sent to jane@example.com with a Zoom link. The other holds are released.");
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  // Nobody is left to read the box's alert, and silence would read as an invitation sent or times released.
  it.each([
    ["confirm", "That time is no longer free.", () => { fireEvent.click(radios()[1]); fireEvent.click(button("Confirm selected time")); }],
    ["release", "Couldn't reach Google Calendar.", () => fireEvent.click(button("Release all holds"))],
  ])("says when a %s that finishes after Home has gone didn't work", async (_case, error, decide) => {
    const answer = deferred();
    server.patch.mockImplementation(() => answer.promise);
    const view = show();
    await waitFor(() => expect(radios()).toHaveLength(3));
    decide();
    await waitFor(() => expect(button("Release all holds").disabled).toBe(true));
    view.unmount();

    await act(async () => { answer.resolve(reply({ error }, 409)); });
    await waitFor(() => expect(crm.notify).toHaveBeenCalledTimes(1));
    // The same words the box's alert would have said.
    expect(crm.notify).toHaveBeenCalledWith(error);
    expect(handlers.onChanged).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  describe("focus", () => {
    it("moves into the box, onto its title, and stays there as the hold comes in", async () => {
      const pending = deferred();
      server.get.mockImplementation(() => pending.promise);
      show();
      const title = screen.getByRole("heading", { name: "Getting the hold…" });
      await waitFor(() => expect(document.activeElement).toBe(title));

      await act(async () => { pending.resolve(reply(hold)); });
      await screen.findByRole("dialog", { name: "Hold for Jane" });
      // The same heading, now saying who the hold is for.
      expect(document.activeElement).toBe(title);
      expect(title.textContent).toBe("Hold for Jane");
    });

    it("goes back to what opened the box when it closes", async () => {
      render(<Owner />);
      const opener = button("Review hold");
      opener.focus();
      fireEvent.click(opener);
      await screen.findByRole("dialog", { name: "Hold for Jane" });

      fireEvent.click(button("Close"));
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });

    it("leaves focus where its owner puts it when the box closes", async () => {
      render(<Owner refocus />);
      // Safari doesn't focus a button on click, so something else has focus when the box opens, and Base UI would give
      // focus back to that.
      button("Earlier").focus();
      const opener = button("Review hold");
      fireEvent.click(opener);
      await screen.findByRole("dialog", { name: "Hold for Jane" });

      fireEvent.click(button("Close"));
      // Base UI gives focus back in a microtask, after the box is gone. Look only once it has had its chance.
      await pause(50);
      expect(document.activeElement).toBe(opener);
    });

    // While a confirm or release is out the picker disables the button that was pressed, and Chrome takes focus off a
    // disabled button, to the page, with nothing left in the box to hold it. jsdom leaves focus on a disabled button, so
    // where focus is here is the box's own doing.
    it.each([
      ["confirm", () => { fireEvent.click(radios()[1]); return button("Confirm selected time"); }],
      ["release", () => button("Release all holds")],
    ])("moves onto the title as a %s goes out", async (_case, pressed) => {
      server.patch.mockImplementation(() => deferred().promise);
      show();
      await settledOnTitle();
      const decide = pressed();
      decide.focus();
      fireEvent.click(decide);

      await waitFor(() => expect(button("Release all holds").disabled).toBe(true));
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Hold for Jane" }));
    });

    // Focus can still leave the box while the request is out, to the page behind it.
    it("comes back into the box, onto its title, when a confirm fails after focus left the box", async () => {
      const answer = deferred();
      server.patch.mockImplementation(() => answer.promise);
      show();
      await settledOnTitle();
      fireEvent.click(radios()[1]);
      fireEvent.click(button("Confirm selected time"));
      document.body.tabIndex = -1;
      act(() => document.body.focus());
      document.body.removeAttribute("tabindex");
      expect(document.activeElement).toBe(document.body);

      await act(async () => { answer.resolve(reply({ error: "That time is no longer free." }, 409)); });
      await screen.findByRole("alert");
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Hold for Jane" }));
    });

    it("stays on a control in the box that focus moved to while the confirm was out, when it fails", async () => {
      const answer = deferred();
      server.patch.mockImplementation(() => answer.promise);
      show();
      await settledOnTitle();
      fireEvent.click(radios()[1]);
      fireEvent.click(button("Confirm selected time"));
      // The hold's email offer, which opens and closes while everything else is locked.
      const offer = screen.getByText("Email offer");
      act(() => offer.focus());

      await act(async () => { answer.resolve(reply({ error: "That time is no longer free." }, 409)); });
      await screen.findByRole("alert");
      expect(document.activeElement).toBe(offer);
    });

    it("stays in the box when Try again takes its own button away", async () => {
      server.get.mockImplementationOnce(async () => reply({ error: "boom" }, 500));
      show();
      const again = await screen.findByRole("button", { name: "Try again" });
      // The second answer is held back, so the box is still waiting when focus is checked.
      server.get.mockImplementationOnce(() => deferred().promise);
      again.focus();
      fireEvent.click(again);

      // Without a move, focus would fall to the page behind the box when the button goes.
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Getting the hold…" }));
    });
  });

  it("closes from the box", async () => {
    server.get.mockImplementation(async () => reply({ error: "Hold not found" }, 404));
    show();
    await screen.findByText("This hold isn't in your list any more.");
    fireEvent.click(button("Close"));
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    // Closing is not leaving for the Holds screen, and changes nothing.
    expect(handlers.onOpenHolds).not.toHaveBeenCalled();
    expect(handlers.onChanged).not.toHaveBeenCalled();
  });

  it("starts over when it is given another hold", async () => {
    server.get.mockImplementation(async (id) => reply(id === "hold-1" ? hold : { ...hold, id, prospect_name: "Lakeside University" }));
    const { rerender } = show();
    await screen.findByRole("dialog", { name: "Hold for Jane" });

    rerender(<HoldBox holdId="hold-2" {...handlers} />);
    // The new hold is looked up, and the last one's times are not kept under its title.
    expect(await screen.findByRole("dialog", { name: "Hold for Lakeside University" })).toBeTruthy();
    expect(server.get.mock.calls.map(([id]) => id)).toEqual(["hold-1", "hold-2"]);
  });
});
