import { describe, expect, it } from "vitest";
import {
  defaultMeetingType,
  normalizeMeetingTypeProfiles,
  selectMeetingTypeByKeywords,
  validateMeetingTypeProfiles,
  MeetingTypeValidationError,
} from "@/lib/meeting-types";

const FALLBACK_LINK = "https://cal.example.com/default";

describe("meeting type profiles", () => {
  it("supplies useful starter rules that inherit the existing booking link", () => {
    const profiles = normalizeMeetingTypeProfiles("", FALLBACK_LINK);

    expect(profiles.map((profile) => profile.name)).toEqual([
      "Regular meeting",
      "Intro call",
      "Working session",
      "Strategy meeting",
      "In person",
    ]);
    expect(profiles.every((profile) => profile.bookingLink === FALLBACK_LINK)).toBe(true);
    expect(profiles.find((profile) => profile.name === "Regular meeting")).toMatchObject({ durationMinutes: 30, meetingMode: "zoom" });
    expect(defaultMeetingType(profiles)?.name).toBe("Intro call");
  });

  it("keeps exactly one enabled profile as the default", () => {
    const profiles = normalizeMeetingTypeProfiles(
      JSON.stringify([
        {
          id: "intro",
          name: "Intro",
          durationMinutes: 30,
          meetingMode: "zoom",
          bookingLink: "https://cal.example.com/intro",
          isDefault: true,
          enabled: false,
        },
        {
          id: "strategy",
          name: "Strategy",
          durationMinutes: 60,
          meetingMode: "zoom",
          bookingLink: "https://cal.example.com/strategy",
          isDefault: false,
          enabled: true,
        },
      ])
    );

    expect(profiles.find((profile) => profile.id === "intro")?.isDefault).toBe(false);
    expect(profiles.find((profile) => profile.id === "strategy")?.isDefault).toBe(true);
  });

  it("selects the configured type from duration, format, and keyword signals", () => {
    const profiles = normalizeMeetingTypeProfiles("", FALLBACK_LINK);

    expect(
      selectMeetingTypeByKeywords(
        "Could we schedule a 60 minute partnership strategy conversation?",
        profiles
      )?.name
    ).toBe("Strategy meeting");
    expect(
      selectMeetingTypeByKeywords(
        "Would you like to meet in person for coffee?",
        profiles
      )?.name
    ).toBe("In person");
    expect(selectMeetingTypeByKeywords("Dinner next week?", profiles)?.name).toBe("In person");
    expect(selectMeetingTypeByKeywords("Two breakfasts in May", profiles)?.name).toBe("In person");
  });

  it("rejects a saved profile without its own or a fallback calendar link", () => {
    expect(() =>
      validateMeetingTypeProfiles([
        {
          id: "intro",
          name: "Intro",
          durationMinutes: 30,
          meetingMode: "zoom",
          bookingLink: "",
          keywords: [],
          isDefault: true,
          enabled: true,
        },
      ])
    ).toThrow(MeetingTypeValidationError);
  });
});
