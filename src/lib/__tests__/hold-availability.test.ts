import { afterEach, describe, expect, it, vi } from "vitest";
const { getOpenSlotsForDay } = vi.hoisted(() => ({ getOpenSlotsForDay: vi.fn() }));
vi.mock("../calendar-busy", () => ({ getOpenSlotsForDay }));
vi.mock("../hold-manager", () => ({ HoldValidationError: class extends Error {} }));
import { checkHoldAvailability } from "../hold-availability";
const input = { prospect_name: "Maya", proposed_times: [{ start: "2099-03-01T15:00:00Z", end: "2099-03-01T15:30:00Z" }] };
afterEach(() => vi.clearAllMocks());
describe("reviewed hold availability", () => {
  it("accepts an available Zoom option", async () => {
    getOpenSlotsForDay.mockResolvedValue({ slots: [{ startIso: "2099-03-01T14:00:00Z", endIso: "2099-03-01T16:00:00Z" }] });
    await expect(checkHoldAvailability(input)).resolves.toBeUndefined();
  });
  it("rejects an option that became busy", async () => {
    getOpenSlotsForDay.mockResolvedValue({ slots: [] });
    await expect(checkHoldAvailability(input)).rejects.toThrow("Calendar availability changed");
  });
  it("requires the full three-hour protection for in-person options", async () => {
    getOpenSlotsForDay.mockResolvedValue({ slots: [{ startIso: "2099-03-01T14:00:00Z", endIso: "2099-03-01T16:00:00Z" }] });
    await expect(checkHoldAvailability({ ...input, meeting_mode: "in_person" })).rejects.toThrow("Calendar availability changed");
    getOpenSlotsForDay.mockResolvedValue({ slots: [{ startIso: "2099-03-01T14:00:00Z", endIso: "2099-03-01T17:00:00Z" }] });
    await expect(checkHoldAvailability({ ...input, meeting_mode: "in_person" })).resolves.toBeUndefined();
  });
  it("checks an evening option across its own hours, travel included", async () => {
    getOpenSlotsForDay.mockResolvedValue({ slots: [{ startIso: "2099-03-01T21:00:00Z", endIso: "2099-03-02T02:00:00Z" }] });
    const dinner = { ...input, meeting_mode: "in_person" as const, proposed_times: [{ start: "2099-03-01T23:00:00Z", end: "2099-03-02T00:00:00Z" }] };
    await expect(checkHoldAvailability(dinner)).resolves.toBeUndefined();
    expect(getOpenSlotsForDay).toHaveBeenCalledWith(expect.objectContaining({
      covering: { start: new Date("2099-03-01T22:00:00Z"), end: new Date("2099-03-02T01:00:00Z") },
    }));
  });
  it("rejects duplicate slots and fails closed when the calendar cannot be read", async () => {
    await expect(checkHoldAvailability({ ...input, proposed_times: [input.proposed_times[0], input.proposed_times[0]] })).rejects.toThrow("overlap");
    getOpenSlotsForDay.mockRejectedValue(new Error("Calendar unavailable"));
    await expect(checkHoldAvailability(input)).rejects.toThrow("Calendar unavailable");
  });
});
