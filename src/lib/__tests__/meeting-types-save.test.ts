import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSetting, setSetting } = vi.hoisted(() => ({ getSetting: vi.fn(), setSetting: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting, setSetting }));

import { getMeetingTypeProfiles, saveMeetingTypeProfiles } from "@/lib/meeting-types";

const stored: Record<string, string> = {};
beforeEach(() => {
  for (const key of Object.keys(stored)) delete stored[key];
  stored.default_booking_link = "https://cal.example.test/arturo";
  getSetting.mockReset().mockImplementation(async (key: string, fallback = "") => stored[key] ?? fallback);
  setSetting.mockReset().mockImplementation(async (key: string, value: string) => { stored[key] = value; });
});

const type = (id: string, durationMinutes: number, bookingLink: string, meetingMode = "zoom") =>
  ({ id, name: id, durationMinutes, meetingMode, bookingLink, keywords: [], enabled: true, isDefault: id === "intro" });

describe("saving meeting types", () => {
  it("keeps types on the default link following it when the default changes", async () => {
    // The editor sends back the default link it showed for types without their own.
    await saveMeetingTypeProfiles([
      type("intro", 30, "https://cal.example.test/arturo"),
      type("in-person", 60, "https://cal.example.test/lunch-hour", "in_person"),
    ]);
    const saved = JSON.parse(stored.meeting_type_profiles) as Array<{ id: string; bookingLink: string }>;
    expect(saved.map((profile) => profile.bookingLink)).toEqual(["", "https://cal.example.test/lunch-hour"]);

    stored.default_booking_link = "https://cal.example.test/arturo-new";
    expect((await getMeetingTypeProfiles()).map((profile) => profile.bookingLink)).toEqual([
      "https://cal.example.test/arturo-new",
      "https://cal.example.test/lunch-hour",
    ]);
  });
});
