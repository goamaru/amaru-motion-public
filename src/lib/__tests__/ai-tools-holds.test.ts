import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * KITT's hold tools must land in the same place as the Holds feature:
 * three options on three distinct days, 3–7 business days out, plus the
 * standard outreach email with the booking link. These tests pin that the
 * AI path is the feature, not a lookalike that skips the email or books
 * tomorrow.
 */

const createCalendarHold = vi.fn();
const suggestCalendarHolds = vi.fn();
const getSetting = vi.fn();
const getSchedulingTimeZone = vi.fn();

vi.mock("@/lib/hold-manager", () => ({
  createCalendarHold: (...a: unknown[]) => createCalendarHold(...a),
}));
vi.mock("@/lib/hold-suggestions", () => ({
  suggestCalendarHolds: (...a: unknown[]) => suggestCalendarHolds(...a),
  DEFAULT_MIN_LEAD_BUSINESS_DAYS: 3,
  DEFAULT_BUSINESS_DAY_WINDOW: 5,
}));
vi.mock("@/lib/settings", () => ({
  getSetting: (...a: unknown[]) => getSetting(...a),
}));
vi.mock("@/lib/calendar-busy", () => ({
  getSchedulingTimeZone: (...a: unknown[]) => getSchedulingTimeZone(...a),
  getOpenSlotsForDay: vi.fn(),
  formatLocalTime: vi.fn(),
}));
vi.mock("@/lib/google-calendar", () => ({
  createEvent: vi.fn(),
  listEvents: vi.fn(),
  getEvent: vi.fn(),
}));
vi.mock("@/lib/calendar-edit", () => ({
  rescheduleCalendarEvent: vi.fn(),
  removeCalendarEvent: vi.fn(),
  updateCalendarEventDetails: vi.fn(),
  AllDayEditError: class extends Error {},
}));
vi.mock("@/lib/db", () => ({ query: vi.fn().mockResolvedValue([]) }));

const { executeTool } = await import("@/lib/ai-tools");

const SLOTS = [
  { start: "2026-07-22T13:00:00.000Z", end: "2026-07-22T13:30:00.000Z" },
  { start: "2026-07-23T13:00:00.000Z", end: "2026-07-23T13:30:00.000Z" },
  { start: "2026-07-24T13:00:00.000Z", end: "2026-07-24T13:30:00.000Z" },
];

beforeEach(() => {
  createCalendarHold.mockReset().mockImplementation(async (input) => ({
    id: "hold-1",
    prospect_name: input.prospect_name,
    proposed_times: input.proposed_times,
    status: "pending",
    google_event_ids: ["e1", "e2", "e3"],
    expires_at: "2026-07-24T16:00:00.000Z",
  }));
  suggestCalendarHolds.mockReset().mockResolvedValue(SLOTS);
  getSchedulingTimeZone.mockReset().mockResolvedValue("America/New_York");
  getSetting.mockReset().mockImplementation(async (key: string, fallback = "") => {
    if (key === "default_booking_link") return "https://cal.com/arturo";
    if (key === "email_from_name") return "Arturo";
    return fallback;
  });
});

describe("create_hold via KITT", () => {
  it("books the standard three options when no times are given", async () => {
    const result = await executeTool("create_hold", {
      prospect_name: "Jane Prospect",
      meeting_mode: "zoom",
      duration_minutes: 30,
    });

    expect(result.success).toBe(true);
    expect(suggestCalendarHolds).toHaveBeenCalledWith(
      expect.objectContaining({
        durationMinutes: 30,
        count: 3,
        distinctDaysOnly: true,
        meetingMode: "zoom",
      })
    );
    expect(createCalendarHold).toHaveBeenCalledWith(
      expect.objectContaining({
        prospect_name: "Jane Prospect",
        proposed_times: SLOTS,
      })
    );
  });

  it("returns the standard outreach email with the booking link", async () => {
    const result = await executeTool("create_hold", {
      prospect_name: "Jane Prospect",
      meeting_mode: "zoom",
      duration_minutes: 30,
    });

    expect(result.success).toBe(true);
    const data = result.data as {
      email_draft: string;
      booking_link: string;
      time_zone: string;
    };
    expect(data.booking_link).toBe("https://cal.com/arturo");
    expect(data.time_zone).toBe("America/New_York");
    expect(data.email_draft).toContain("Hi Jane,");
    expect(data.email_draft).toContain("Wednesday, July 22");
    expect(data.email_draft).toContain("https://cal.com/arturo");
  });

  it("still returns the email draft when exact times are supplied", async () => {
    const result = await executeTool("create_hold", {
      prospect_name: "Jane Prospect",
      proposed_times: SLOTS,
    });

    expect(result.success).toBe(true);
    expect(suggestCalendarHolds).not.toHaveBeenCalled();
    const data = result.data as { email_draft: string };
    expect(data.email_draft).toContain("Hi Jane,");
  });

  it("refuses the auto flow when no booking link is configured", async () => {
    getSetting.mockImplementation(async (key: string, fallback = "") =>
      key === "email_from_name" ? "Arturo" : fallback
    );

    const result = await executeTool("create_hold", {
      prospect_name: "Jane Prospect",
      duration_minutes: 30,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/calendar link/i);
    expect(createCalendarHold).not.toHaveBeenCalled();
  });

  it("keeps the hold but says why the email draft is missing for odd slot counts", async () => {
    const twoSlots = SLOTS.slice(0, 2);
    const result = await executeTool("create_hold", {
      prospect_name: "Jane Prospect",
      proposed_times: twoSlots,
    });

    expect(result.success).toBe(true);
    expect(createCalendarHold).toHaveBeenCalled();
    const data = result.data as { email_draft: null; email_draft_note: string };
    expect(data.email_draft).toBeNull();
    expect(data.email_draft_note).toMatch(/three/i);
  });
});

describe("booking links via KITT", () => {
  it("sends the link of the meeting type the hold matches, falling back to the default", async () => {
    const profiles = [
      { id: "intro-call", name: "Intro call", durationMinutes: 30, meetingMode: "zoom", bookingLink: "https://cal.com/arturo", keywords: [], isDefault: true, enabled: true },
      { id: "in-person", name: "In person", durationMinutes: 60, meetingMode: "in_person", bookingLink: "https://cal.com/arturo/lunch-hour", keywords: [], isDefault: false, enabled: true },
    ];
    getSetting.mockImplementation(async (key: string, fallback = "") =>
      key === "meeting_type_profiles" ? JSON.stringify(profiles)
        : key === "default_booking_link" ? "https://cal.com/arturo"
          : key === "email_from_name" ? "Arturo" : fallback);
    suggestCalendarHolds.mockResolvedValue(SLOTS.map((slot) => ({
      start: slot.start, end: new Date(Date.parse(slot.start) + 60 * 60 * 1000).toISOString(),
    })));

    const lunch = await executeTool("create_hold", { prospect_name: "Jane Prospect", meeting_mode: "in_person", duration_minutes: 60, meal: "lunch" });
    expect(lunch.success).toBe(true);
    const held = lunch.data as { booking_link: string; email_draft: string };
    expect(held.booking_link).toBe("https://cal.com/arturo/lunch-hour");
    expect(held.email_draft).toContain("https://cal.com/arturo/lunch-hour");
    expect(held.email_draft).not.toMatch(/https:\/\/cal\.com\/arturo\s/);

    // No 45-minute type: the default link.
    const preview = await executeTool("suggest_hold_times", { meeting_mode: "zoom", duration_minutes: 45 });
    expect((preview.data as { booking_link: string }).booking_link).toBe("https://cal.com/arturo");
  });
});

describe("meals via KITT", () => {
  it("books a dinner only at dinner times", async () => {
    const result = await executeTool("create_hold", {
      prospect_name: "Jane Prospect",
      meeting_mode: "in_person",
      duration_minutes: 60,
      meal: "dinner",
    });

    expect(result.success).toBe(true);
    expect(suggestCalendarHolds).toHaveBeenCalledWith(
      expect.objectContaining({ startTimes: ["18:30", "19:00", "19:30"] })
    );
    expect(createCalendarHold.mock.calls[0][0]).not.toHaveProperty("meal");
  });

  it("previews lunch times, and refuses a meal it doesn't know", async () => {
    await executeTool("suggest_hold_times", { meal: "lunch", duration_minutes: 60 });
    expect(suggestCalendarHolds).toHaveBeenCalledWith(
      expect.objectContaining({ startTimes: ["12:00", "12:30", "13:00"] })
    );

    const result = await executeTool("create_hold", { prospect_name: "Jane", meal: "brunch" });
    expect(result).toEqual({ success: false, error: "Meal must be breakfast, lunch, or dinner" });
  });
});

describe("suggest_hold_times via KITT", () => {
  it("reports the configured scheduling time zone, not a hardcoded one", async () => {
    getSchedulingTimeZone.mockResolvedValue("America/Chicago");

    const result = await executeTool("suggest_hold_times", {});

    expect(result.success).toBe(true);
    expect((result.data as { time_zone: string }).time_zone).toBe(
      "America/Chicago"
    );
  });

  it("searches the default 3–7 business-day window", async () => {
    await executeTool("suggest_hold_times", {});

    expect(suggestCalendarHolds).toHaveBeenCalledWith(
      expect.objectContaining({
        count: 3,
        businessDays: 5,
        distinctDaysOnly: true,
      })
    );
  });
});
