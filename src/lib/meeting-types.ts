import { getSetting, setSetting } from "@/lib/settings";
import {
  BOOKING_LINK_KEY,
  MEETING_TYPE_PROFILES_KEY,
} from "@/lib/settings-helpers";
import type { MeetingMode } from "@/lib/types";

export type MeetingDuration = 30 | 45 | 60;

export interface MeetingTypeProfile {
  id: string;
  name: string;
  durationMinutes: MeetingDuration;
  meetingMode: MeetingMode;
  bookingLink: string;
  keywords: string[];
  isDefault: boolean;
  enabled: boolean;
}

const ALLOWED_DURATIONS = new Set<number>([30, 45, 60]);
const MAX_PROFILES = 12;

export class MeetingTypeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeetingTypeValidationError";
  }
}

export function defaultMeetingTypeProfiles(
  fallbackBookingLink = ""
): MeetingTypeProfile[] {
  const bookingLink = normalizedUrl(fallbackBookingLink, "");
  return [
    {
      id: "regular-meeting",
      name: "Regular meeting",
      durationMinutes: 30,
      meetingMode: "zoom",
      bookingLink,
      keywords: ["regular", "catch up", "check in"],
      isDefault: false,
      enabled: true,
    },
    {
      id: "intro-call",
      name: "Intro call",
      durationMinutes: 30,
      meetingMode: "zoom",
      bookingLink,
      keywords: ["intro", "connect", "learn more", "first conversation"],
      isDefault: true,
      enabled: true,
    },
    {
      id: "working-session",
      name: "Working session",
      durationMinutes: 45,
      meetingMode: "zoom",
      bookingLink,
      keywords: ["review", "workshop", "walk through", "planning"],
      isDefault: false,
      enabled: true,
    },
    {
      id: "strategy-meeting",
      name: "Strategy meeting",
      durationMinutes: 60,
      meetingMode: "zoom",
      bookingLink,
      keywords: ["strategy", "proposal", "partnership", "decision"],
      isDefault: false,
      enabled: true,
    },
    {
      id: "in-person",
      name: "In person",
      durationMinutes: 60,
      meetingMode: "in_person",
      bookingLink,
      keywords: ["coffee", "lunch", "office", "in person"],
      isDefault: false,
      enabled: true,
    },
  ];
}

function profileId(value: unknown, index: number): string {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return normalized || `meeting-type-${index + 1}`;
}

function normalizedUrl(value: unknown, fallbackBookingLink: string): string {
  const raw = String(value ?? "").trim() || fallbackBookingLink.trim();
  if (!raw) return "";
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : "";
  } catch {
    return "";
  }
}

function profileFromUnknown(
  value: unknown,
  index: number,
  fallbackBookingLink: string
): MeetingTypeProfile | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const name = String(row.name ?? "").trim().slice(0, 80);
  const duration = Number(row.durationMinutes);
  if (!name || !ALLOWED_DURATIONS.has(duration)) return null;

  const keywords = Array.isArray(row.keywords)
    ? row.keywords
        .map((keyword) => String(keyword).trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 12)
    : String(row.keywords ?? "")
        .split(",")
        .map((keyword) => keyword.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 12);

  return {
    id: profileId(row.id || name, index),
    name,
    durationMinutes: duration as MeetingDuration,
    meetingMode: row.meetingMode === "in_person" ? "in_person" : "zoom",
    bookingLink: normalizedUrl(row.bookingLink, fallbackBookingLink),
    keywords,
    isDefault: row.isDefault === true,
    enabled: row.enabled !== false,
  };
}

export function normalizeMeetingTypeProfiles(
  value: unknown,
  fallbackBookingLink = ""
): MeetingTypeProfile[] {
  let parsed = value;
  if (typeof value === "string") {
    if (!value.trim()) return defaultMeetingTypeProfiles(fallbackBookingLink);
    try {
      parsed = JSON.parse(value);
    } catch {
      return defaultMeetingTypeProfiles(fallbackBookingLink);
    }
  }

  if (!Array.isArray(parsed)) {
    return defaultMeetingTypeProfiles(fallbackBookingLink);
  }

  const usedIds = new Set<string>();
  const profiles = parsed
    .slice(0, MAX_PROFILES)
    .map((profile, index) => profileFromUnknown(profile, index, fallbackBookingLink))
    .filter((profile): profile is MeetingTypeProfile => !!profile)
    .map((profile, index) => {
      let id = profile.id;
      while (usedIds.has(id)) id = `${profile.id}-${index + 1}`;
      usedIds.add(id);
      return { ...profile, id };
    });

  if (profiles.length === 0) {
    return defaultMeetingTypeProfiles(fallbackBookingLink);
  }

  const firstEnabledIndex = profiles.findIndex((profile) => profile.enabled);
  const declaredDefaultIndex = profiles.findIndex(
    (profile) => profile.enabled && profile.isDefault
  );
  const defaultIndex =
    declaredDefaultIndex >= 0 ? declaredDefaultIndex : firstEnabledIndex;

  return profiles.map((profile, index) => ({
    ...profile,
    isDefault: index === defaultIndex,
  }));
}

export function validateMeetingTypeProfiles(
  value: unknown,
  fallbackBookingLink = ""
): MeetingTypeProfile[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new MeetingTypeValidationError("Add at least one meeting type");
  }
  if (value.length > MAX_PROFILES) {
    throw new MeetingTypeValidationError(
      `Keep the meeting type list to ${MAX_PROFILES} or fewer`
    );
  }

  const profiles = value.map((profile, index) => {
    const normalized = profileFromUnknown(profile, index, fallbackBookingLink);
    if (!normalized) {
      throw new MeetingTypeValidationError(
        `Meeting type ${index + 1} needs a name and a 30, 45, or 60 minute duration`
      );
    }
    if (!normalized.bookingLink) {
      throw new MeetingTypeValidationError(
        `${normalized.name} needs a valid calendar link`
      );
    }
    return normalized;
  });

  const ids = new Set(profiles.map((profile) => profile.id));
  if (ids.size !== profiles.length) {
    throw new MeetingTypeValidationError("Every meeting type needs a unique name");
  }

  const enabled = profiles.filter((profile) => profile.enabled);
  if (enabled.length === 0) {
    throw new MeetingTypeValidationError("Keep at least one meeting type enabled");
  }
  const selectedDefault = enabled.find((profile) => profile.isDefault) ?? enabled[0];
  return profiles.map((profile) => ({
    ...profile,
    isDefault: profile.id === selectedDefault.id,
  }));
}

export function serializeMeetingTypeProfiles(
  profiles: MeetingTypeProfile[]
): string {
  return JSON.stringify(profiles);
}

export async function getMeetingTypeProfiles(): Promise<MeetingTypeProfile[]> {
  const [saved, fallbackBookingLink] = await Promise.all([
    getSetting(MEETING_TYPE_PROFILES_KEY, ""),
    getSetting(BOOKING_LINK_KEY, ""),
  ]);
  return normalizeMeetingTypeProfiles(saved, fallbackBookingLink);
}

export async function saveMeetingTypeProfiles(
  value: unknown
): Promise<MeetingTypeProfile[]> {
  const fallbackBookingLink = await getSetting(BOOKING_LINK_KEY, "");
  const profiles = validateMeetingTypeProfiles(value, fallbackBookingLink);
  // A type on the default link stores no copy of it, so it follows the
  // default when that changes; reading fills it back in.
  const defaultLink = normalizedUrl(fallbackBookingLink, "");
  await setSetting(
    MEETING_TYPE_PROFILES_KEY,
    serializeMeetingTypeProfiles(
      profiles.map((profile) =>
        defaultLink && profile.bookingLink === defaultLink
          ? { ...profile, bookingLink: "" }
          : profile
      )
    )
  );
  return profiles;
}

export function defaultMeetingType(
  profiles: MeetingTypeProfile[]
): MeetingTypeProfile | null {
  const enabled = profiles.filter((profile) => profile.enabled);
  return enabled.find((profile) => profile.isDefault) ?? enabled[0] ?? null;
}

export function selectMeetingTypeByKeywords(
  text: string,
  profiles: MeetingTypeProfile[]
): MeetingTypeProfile | null {
  const normalizedText = text.toLowerCase();
  const explicitDuration = normalizedText.match(
    /\b(30|45|60)\s*(?:minutes?|mins?|m)\b/
  );
  const wantsInPerson =
    /\b(in[ -]?person|coffee|(?:breakfast|lunch|dinner)(?:es|s)?|meet at|come by|office)\b/i.test(text);

  const enabled = profiles.filter((profile) => profile.enabled);
  if (enabled.length === 0) return null;

  return enabled
    .map((profile) => {
      let score = profile.isDefault ? 1 : 0;
      if (normalizedText.includes(profile.name.toLowerCase())) score += 8;
      if (
        explicitDuration &&
        profile.durationMinutes === Number(explicitDuration[1])
      ) {
        score += 5;
      }
      if (wantsInPerson === (profile.meetingMode === "in_person")) score += 4;
      for (const keyword of profile.keywords) {
        if (normalizedText.includes(keyword.toLowerCase())) score += 3;
      }
      return { profile, score };
    })
    .sort((a, b) => b.score - a.score)[0]?.profile ?? null;
}
