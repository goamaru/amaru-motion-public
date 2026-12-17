import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getMeetingTypeProfiles,
  requireAuth,
  saveMeetingTypeProfiles,
} = vi.hoisted(() => ({
  getMeetingTypeProfiles: vi.fn(),
  requireAuth: vi.fn(),
  saveMeetingTypeProfiles: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/meeting-types", () => ({
  getMeetingTypeProfiles,
  saveMeetingTypeProfiles,
  MeetingTypeValidationError: class MeetingTypeValidationError extends Error {},
}));

import { GET, PUT } from "@/app/api/meeting-types/route";

const profiles = [
  {
    id: "intro-call",
    name: "Intro call",
    durationMinutes: 30,
    meetingMode: "zoom",
    bookingLink: "https://cal.example.com/intro",
    keywords: ["intro"],
    isDefault: true,
    enabled: true,
  },
];

beforeEach(() => {
  requireAuth.mockReset().mockResolvedValue(null);
  getMeetingTypeProfiles.mockReset().mockResolvedValue(profiles);
  saveMeetingTypeProfiles.mockReset().mockResolvedValue(profiles);
});

describe("/api/meeting-types", () => {
  it("returns the configured meeting rules", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(profiles);
  });

  it("validates and saves the complete rule set", async () => {
    const response = await PUT(
      new Request("https://motion.test/api/meeting-types", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profiles }),
      }) as never
    );

    expect(saveMeetingTypeProfiles).toHaveBeenCalledWith(profiles);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(profiles);
  });
});
