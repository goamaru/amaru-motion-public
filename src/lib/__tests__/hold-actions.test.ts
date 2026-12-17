import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmHold, releaseHold } from "@/lib/hold-actions";
import type { Hold } from "@/lib/types";

// Confirming a hold sends a real calendar invitation and releasing one deletes
// calendar events, so every request here is answered by a stub.

const NOW = new Date("2026-10-22T15:00:00.000Z").getTime();
const HOUR = 3_600_000;

const hold: Hold = {
  id: "hold-1",
  prospect_name: "Jane",
  prospect_email: "jane@example.com",
  proposed_times: [
    { start: "2026-07-28T14:00:00.000Z", end: "2026-07-28T14:30:00.000Z", google_event_id: "event-1" },
    { start: "2026-07-29T15:00:00.000Z", end: "2026-07-29T15:30:00.000Z", google_event_id: "event-2" },
  ],
  status: "pending",
  confirmed_time: null,
  google_event_ids: ["event-1", "event-2"],
  outreach_channel: "email",
  message_draft: null,
  expires_at: new Date(NOW + HOUR).toISOString(),
  created_at: "2026-07-27T12:00:00.000Z",
  updated_at: "2026-07-27T12:00:00.000Z",
};

const fetchMock = vi.fn();

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("confirmHold", () => {
  it("asks the server to confirm the chosen time", async () => {
    fetchMock.mockResolvedValue(json({}));

    await confirmHold(hold, "2026-07-29T15:00:00.000Z");

    expect(fetchMock.mock.calls).toEqual([
      [
        "/api/holds/hold-1",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: '{"status":"confirmed","confirmed_time":"2026-07-29T15:00:00.000Z"}',
        },
      ],
    ]);
  });

  it.each([
    ["a Zoom link", { provider: "zoom", invited: true }, "Invite sent to jane@example.com with a Zoom link. The other holds are released."],
    ["a Google Meet link", { provider: "google-meet", invited: true }, "Invite sent to jane@example.com with a Google Meet link. The other holds are released."],
    ["no link", { provider: "none", invited: true }, "Invite sent to jane@example.com. The other holds are released."],
  ])("says the invite went out, with %s", async (_link, confirmation, note) => {
    fetchMock.mockResolvedValue(json({ ...hold, status: "confirmed", confirmation }));

    expect(await confirmHold(hold, hold.proposed_times[1].start)).toEqual({ ok: true, note });
  });

  it.each([
    ["a Zoom link", { provider: "zoom", invited: false }, "Confirmed with a Zoom link. Add an email to the hold next time and the invite goes out automatically."],
    ["a Google Meet link", { provider: "google-meet", invited: false }, "Confirmed with a Google Meet link. Add an email to the hold next time and the invite goes out automatically."],
    ["no link", { provider: "none", invited: false }, "Confirmed. Add an email to the hold next time and the invite goes out automatically."],
  ])("says no invite went out, with %s", async (_link, confirmation, note) => {
    fetchMock.mockResolvedValue(json({ ...hold, status: "confirmed", confirmation }));

    expect(await confirmHold(hold, hold.proposed_times[1].start)).toEqual({ ok: true, note });
  });

  it("names the person when the hold has no email", async () => {
    fetchMock.mockResolvedValue(json({ confirmation: { provider: "zoom", invited: true } }));

    expect(await confirmHold({ ...hold, prospect_email: null }, hold.proposed_times[0].start)).toEqual({
      ok: true,
      note: "Invite sent to Jane with a Zoom link. The other holds are released.",
    });
  });

  it("has no note when the answer has no confirmation", async () => {
    fetchMock.mockResolvedValueOnce(json({ ...hold, status: "confirmed" }));
    expect(await confirmHold(hold, hold.proposed_times[0].start)).toEqual({ ok: true, note: null });

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await confirmHold(hold, hold.proposed_times[0].start)).toEqual({ ok: true, note: null });
  });

  it("gives the server's own words when it says no", async () => {
    fetchMock.mockResolvedValue(json({ error: "That time is no longer free." }, 409));

    expect(await confirmHold(hold, hold.proposed_times[0].start)).toEqual({ ok: false, error: "That time is no longer free." });
  });

  it("falls back to its own words when the server gives none", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Bad gateway", { status: 502 }));
    expect(await confirmHold(hold, hold.proposed_times[0].start)).toEqual({ ok: false, error: "Could not confirm this hold" });

    fetchMock.mockResolvedValueOnce(json({ error: 500 }, 500));
    expect(await confirmHold(hold, hold.proposed_times[0].start)).toEqual({ ok: false, error: "Could not confirm this hold" });
  });

  it("reports a failed request instead of throwing", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await confirmHold(hold, hold.proposed_times[0].start)).toEqual({ ok: false, error: "Failed to fetch" });

    fetchMock.mockRejectedValueOnce("offline");
    expect(await confirmHold(hold, hold.proposed_times[0].start)).toEqual({ ok: false, error: "Could not confirm this hold" });
  });
});

describe("releaseHold", () => {
  const bodyOfLastRequest = () => JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));

  it("declines a hold that has not reached its expiry", async () => {
    fetchMock.mockResolvedValue(json({}));

    expect(await releaseHold(hold)).toEqual({ ok: true, note: "Released all calendar holds for Jane." });

    expect(fetchMock.mock.calls).toEqual([
      [
        "/api/holds/hold-1",
        { method: "PATCH", headers: { "Content-Type": "application/json" }, body: '{"status":"declined"}' },
      ],
    ]);
  });

  it("declines a hold that has no expiry", async () => {
    fetchMock.mockResolvedValue(json({}));

    await releaseHold({ ...hold, expires_at: null });

    expect(bodyOfLastRequest()).toEqual({ status: "declined" });
  });

  it("marks a hold as expired once its own expiry has come, the instant it does included", async () => {
    fetchMock.mockResolvedValue(json({}));

    await releaseHold({ ...hold, expires_at: new Date(NOW - HOUR).toISOString() });
    expect(bodyOfLastRequest()).toEqual({ status: "expired" });

    await releaseHold({ ...hold, expires_at: new Date(NOW).toISOString() });
    expect(bodyOfLastRequest()).toEqual({ status: "expired" });

    await releaseHold({ ...hold, expires_at: new Date(NOW + 1).toISOString() });
    expect(bodyOfLastRequest()).toEqual({ status: "declined" });
  });

  it("names the person in the note", async () => {
    fetchMock.mockResolvedValue(json({}));

    expect(await releaseHold({ ...hold, prospect_name: "Marcus Webb" })).toEqual({
      ok: true,
      note: "Released all calendar holds for Marcus Webb.",
    });
  });

  it("gives the server's own words when it says no", async () => {
    fetchMock.mockResolvedValue(json({ error: "Calendar is unreachable." }, 502));

    expect(await releaseHold(hold)).toEqual({ ok: false, error: "Calendar is unreachable." });
  });

  it("falls back to its own words when the server gives none", async () => {
    fetchMock.mockResolvedValue(new Response("Bad gateway", { status: 502 }));

    expect(await releaseHold(hold)).toEqual({ ok: false, error: "Could not release this hold" });
  });

  it("reports a failed request instead of throwing", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await releaseHold(hold)).toEqual({ ok: false, error: "Failed to fetch" });

    fetchMock.mockRejectedValueOnce("offline");
    expect(await releaseHold(hold)).toEqual({ ok: false, error: "Could not release this hold" });
  });
});
