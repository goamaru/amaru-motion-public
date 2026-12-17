// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Hold } from "@/lib/types";
import { HoldsPanel } from "@/components/workbench/holds-panel";

// The Holds screen's picker, Confirm and Release as the person sees them: the
// wording, the locked controls while a request runs, and when the picker closes.
// Pinned so the picker can be shared with other screens without changing here.

const times = [
  { start: "2026-07-28T14:00:00.000Z", end: "2026-07-28T14:30:00.000Z", google_event_id: "event-1" },
  { start: "2026-07-29T15:00:00.000Z", end: "2026-07-29T15:30:00.000Z", google_event_id: "event-2" },
  { start: "2026-07-30T16:00:00.000Z", end: "2026-07-30T16:30:00.000Z", google_event_id: "event-3" },
];

function makeHold(overrides: Partial<Hold> = {}): Hold {
  return {
    id: "hold-1",
    prospect_name: "Jane",
    prospect_email: "jane@example.com",
    proposed_times: times,
    status: "pending",
    confirmed_time: null,
    google_event_ids: ["event-1", "event-2", "event-3"],
    outreach_channel: "email",
    message_draft: "Three proposed times",
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    created_at: "2026-07-27T12:00:00.000Z",
    updated_at: "2026-07-27T12:00:00.000Z",
    ...overrides,
  };
}

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

/** Answers the Holds screen's requests; every request is recorded and none leaves the test. */
function stubHolds({ holds, patch }: { holds: () => Hold[]; patch: (body: Record<string, unknown>) => Response | Promise<Response> }) {
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ url: input, method, body });
    if (input === "/api/holds/reconcile") return json({});
    if (input === "/api/holds" && method === "GET") return json(holds());
    if (input === "/api/holds/hold-1" && method === "PATCH") return patch(body ?? {});
    return json({ error: `Unexpected request: ${method} ${input}` }, 500);
  }));
  return calls;
}

const listLoads = (calls: Array<{ url: string; method: string }>) => calls.filter((call) => call.url === "/api/holds" && call.method === "GET").length;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

async function openPicker() {
  fireEvent.click(await screen.findByRole("button", { name: "View held times for Jane" }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Holds screen picker", () => {
  it("says the invite went out, closes the picker and reloads the list after a confirm", async () => {
    const calls = stubHolds({ holds: () => [makeHold()], patch: () => json({ confirmation: { provider: "zoom", invited: true } }) });
    render(<HoldsPanel />);
    await openPicker();
    expect(screen.getByText("Held times")).toBeTruthy();
    expect(screen.getByText("Option 1")).toBeTruthy();
    expect(screen.getByText("Confirming sends a calendar invitation to jane@example.com.")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("radio")[1]);
    fireEvent.click(button("Confirm selected time"));

    expect((await screen.findByRole("status")).textContent).toBe("Invite sent to jane@example.com with a Zoom link. The other holds are released.");
    await waitFor(() => expect(screen.queryAllByRole("radio")).toHaveLength(0));
    expect(screen.getByRole("button", { name: "View held times for Jane" }).getAttribute("aria-expanded")).toBe("false");
    expect(listLoads(calls)).toBe(2);
  });

  it("leaves the status line alone when the answer has no confirmation, and still closes", async () => {
    const calls = stubHolds({ holds: () => [makeHold()], patch: () => json(makeHold({ status: "confirmed" })) });
    render(<HoldsPanel />);
    await openPicker();
    fireEvent.click(screen.getAllByRole("radio")[0]);
    fireEvent.click(button("Confirm selected time"));

    await waitFor(() => expect(screen.queryAllByRole("radio")).toHaveLength(0));
    expect(screen.queryByRole("status")).toBeNull();
    expect(listLoads(calls)).toBe(2);
  });

  it("keeps the picker open, with the pick kept, and says why when a confirm fails", async () => {
    stubHolds({ holds: () => [makeHold()], patch: () => json({ error: "That time is no longer free." }, 409) });
    render(<HoldsPanel />);
    await openPicker();
    fireEvent.click(screen.getAllByRole("radio")[1]);
    fireEvent.click(button("Confirm selected time"));

    expect((await screen.findByRole("alert")).textContent).toBe("That time is no longer free.");
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((radio) => radio.checked)).toEqual([false, true, false]);
    expect(button("Confirm selected time").disabled).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says Confirming… and locks the picker and the row while a confirm is in flight", async () => {
    let answer!: (res: Response) => void;
    stubHolds({ holds: () => [makeHold()], patch: () => new Promise<Response>((resolve) => { answer = resolve; }) });
    render(<HoldsPanel />);
    await openPicker();
    fireEvent.click(screen.getAllByRole("radio")[0]);
    fireEvent.click(button("Confirm selected time"));

    expect((await screen.findByRole("button", { name: "Confirming…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(button("Release all holds").disabled).toBe(true);
    expect(button("Release hold for Jane").disabled).toBe(true);
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).every((radio) => radio.disabled)).toBe(true);

    await act(async () => { answer(json({ confirmation: { provider: "zoom", invited: true } })); });
    await waitFor(() => expect(screen.queryAllByRole("radio")).toHaveLength(0));
  });

  it.each([
    ["declines a hold that is still live", Date.now() + 3_600_000, "declined"],
    ["marks a hold past its own expiry as expired", Date.now() - 3_600_000, "expired"],
  ])("Release all holds %s", async (_name, expiresAt, status) => {
    let holds = [makeHold({ expires_at: new Date(expiresAt).toISOString() })];
    const calls = stubHolds({ holds: () => holds, patch: () => { holds = []; return json({}); } });
    render(<HoldsPanel />);
    await openPicker();
    fireEvent.click(button("Release all holds"));

    expect((await screen.findByRole("status")).textContent).toBe("Released all calendar holds for Jane.");
    expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([{ status }]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "View held times for Jane" })).toBeNull());
    expect(listLoads(calls)).toBe(2);
  });

  it("says why when a release fails, and keeps the picker", async () => {
    stubHolds({ holds: () => [makeHold()], patch: () => json({ error: "Calendar is unreachable." }, 502) });
    render(<HoldsPanel />);
    await openPicker();
    fireEvent.click(button("Release all holds"));

    expect((await screen.findByRole("alert")).textContent).toBe("Calendar is unreachable.");
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("Release all holds").disabled).toBe(false);
  });

  it("keeps the ticked time when the row is closed and opened again", async () => {
    const calls = stubHolds({ holds: () => [makeHold()], patch: () => json({ confirmation: { provider: "zoom", invited: true } }) });
    render(<HoldsPanel />);
    await openPicker();
    fireEvent.click(screen.getAllByRole("radio")[1]);

    fireEvent.click(screen.getByRole("button", { name: "Collapse hold details for Jane" }));
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    await openPicker();

    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((radio) => radio.checked)).toEqual([false, true, false]);
    fireEvent.click(button("Confirm selected time"));
    await waitFor(() => expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([{ status: "confirmed", confirmed_time: times[1].start }]));
  });

  it("words a single held time as a review, not a choice", async () => {
    stubHolds({ holds: () => [makeHold({ proposed_times: [times[0]] })], patch: () => json({}) });
    render(<HoldsPanel />);
    await openPicker();

    expect(screen.getByText("Review the held time, then confirm it or release it.")).toBeTruthy();
    expect(screen.queryByText("Option 1")).toBeNull();
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(button("Confirm this meeting time").disabled).toBe(true);
  });

  it("shows a confirmed hold's time read-only, with a Close button", async () => {
    stubHolds({ holds: () => [makeHold({ status: "confirmed", confirmed_time: times[1].start, proposed_times: [times[1]] })], patch: () => json({}) });
    render(<HoldsPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Confirmed" }));
    await openPicker();

    expect(screen.getByText("Confirmed hold")).toBeTruthy();
    expect(screen.getByText("This is the time retained on your calendar.")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);

    fireEvent.click(button("Close"));
    expect(screen.queryByText("Confirmed hold")).toBeNull();
  });
});
