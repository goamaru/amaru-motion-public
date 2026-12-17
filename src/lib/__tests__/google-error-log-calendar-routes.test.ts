import { format } from "node:util";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failedTokenRefresh } from "./fixtures/google-refresh-error";

const m = vi.hoisted(() => ({ createHold: vi.fn(), listEvents: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: async () => null }));
vi.mock("@/lib/hold-manager", () => ({
  createCalendarHold: m.createHold,
  HoldValidationError: class extends Error {},
}));
vi.mock("@/lib/hold-availability", () => ({
  checkHoldAvailability: vi.fn(),
  HoldAvailabilityChanged: class extends Error {},
}));
vi.mock("@/lib/google-calendar", () => ({ listEvents: m.listEvents }));
vi.mock("@/lib/calendar-busy", () => ({ getSchedulingTimeZone: async () => "America/New_York" }));
import { POST as createHold } from "@/app/api/holds/route";
import { GET as today } from "@/app/api/calendar/today/route";

const TOKEN = "1//refresh-token-that-must-stay-out-of-logs";
/** Each console.error line as the server log shows it. */
const logged = () => vi.mocked(console.error).mock.calls.map((args) => format(...args));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("Calendar routes when Google can't refresh the user's sign-in", () => {
  it("logs a failed hold by what went wrong, without the refresh token", async () => {
    m.createHold.mockRejectedValue(failedTokenRefresh(TOKEN));

    const response = await createHold(
      new NextRequest("http://localhost/api/holds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prospect_name: "Lena Ortega", proposed_times: [] }),
      }),
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "backendError" });
    expect(logged()).toEqual([expect.stringContaining("backendError")]);
    expect(logged().join("\n")).not.toContain(TOKEN);
  });

  // Already logged the message alone; this keeps it that way.
  it("logs a failed read of today's calendar by its message alone", async () => {
    m.listEvents.mockRejectedValue(failedTokenRefresh(TOKEN));

    const response = await today();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "backendError" });
    expect(logged()).toEqual([expect.stringContaining("backendError")]);
    expect(logged().join("\n")).not.toContain(TOKEN);
  });
});
