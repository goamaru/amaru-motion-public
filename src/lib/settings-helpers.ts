/**
 * Pure helpers for the Settings screen (docs/design-handoff/v5-platform/
 * README.md, screen 8; src/components/workbench/settings-panel.tsx). No
 * React, no fetch — given already-fetched settings data, decide what a row
 * should show or which key(s) to write.
 *
 * `settings.key` is a DB PRIMARY KEY (see src/lib/settings.ts) — every
 * lookup here searches by key across *all* categories rather than assuming
 * a specific category name, since the live grouping for a couple of these
 * keys ('ai') doesn't match the shorthand ("general.…") used when this
 * screen was briefed. Key-only lookup is the one thing that can't disagree
 * with production.
 */

import { GOOGLE_REAUTH_CODE } from "./google-reauth";

export interface SettingRow {
  key: string;
  value: string;
}

export type SettingsByCategory = Record<string, SettingRow[]>;

/* ─── Real setting keys this screen reads/writes (src/lib/settings.ts) ── */
export const EMAIL_FROM_NAME_KEY = "email_from_name";
export const BOOKING_LINK_KEY = "default_booking_link";
export const MEETING_TYPE_PROFILES_KEY = "meeting_type_profiles";
export const SCHEDULING_TIME_ZONE_KEY = "scheduling_time_zone";
export const DRAFT_VOICE_EXAMPLES_KEY = "draft_voice_examples";
export const ABOUT_YOU_TEXT_KEY = "about_you_text";
export const ABOUT_YOU_LINKS_KEY = "about_you_links"; // JSON SharedLink[]
export const DRAFT_WRITER_ENABLED_KEY = "draft_writer_enabled"; // "true" | "false"
export const DRAFT_WRITER_EFFORT_KEY = "draft_writer_effort"; // "low" | "medium"
export const ASSISTANT_MEMORY_KEY = "assistant_memory_enabled";
export const ASSISTANT_VOICE_KEY = "assistant_voice_control_enabled";
// NOTE: there is deliberately no HUBSPOT_KEYS here. HubSpot's token may come from
// the settings table OR process.env.HUBSPOT_ACCESS_TOKEN (getAccessToken in
// src/lib/hubspot.ts), and the env fallback is invisible to GET /api/settings — so
// presence-checking settings reports a working HubSpot as disconnected. Ask the
// server instead: GET /api/integrations/hubspot -> { configured }.
export const FIREFLIES_KEYS = ["fireflies_api_key"] as const;
export const ZOOM_KEYS = ["zoom_client_id", "zoom_client_secret", "zoom_account_id"] as const;
export const GOOGLE_MAPS_KEYS = ["google_places_api_key"] as const;

/**
 * Find a setting's value by key, searching every category. `undefined` when
 * the key isn't present in the payload at all — distinct from an
 * existing-but-empty value (`""` for an unset credential).
 */
export function findSettingValue(
  settings: SettingsByCategory | null | undefined,
  key: string
): string | undefined {
  if (!settings) return undefined;
  for (const rows of Object.values(settings)) {
    const hit = rows.find((row) => row.key === key);
    if (hit) return hit.value;
  }
  return undefined;
}

/**
 * True for any real, non-whitespace value. Secret values arrive pre-masked
 * from GET /api/settings (see getAllSettings in settings.ts) — this only
 * ever checks presence/length, never content, so it never needs — or sees —
 * a raw credential.
 */
export function isSettingPresent(value: string | undefined | null): boolean {
  return !!value && value.trim().length > 0;
}

/**
 * "true" (case-insensitive, trimmed) reads as on; everything else —
 * including a missing key — falls back to `fallback`.
 */
export function parseBooleanSetting(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.trim().toLowerCase() === "true";
}

/**
 * The design's "presence of a configured credential ⇒ Connected" rule
 * (README.md, screen 8): every one of `keys` must resolve to a non-empty
 * value. An empty `keys` list is vacuously connected — callers always pass
 * at least one key, so this only matters for tests exercising the edge.
 */
export function isIntegrationConnected(
  settings: SettingsByCategory | null | undefined,
  keys: readonly string[]
): boolean {
  return keys.every((key) => isSettingPresent(findSettingValue(settings, key)));
}

/**
 * Returns a new settings payload with exactly one key's value replaced —
 * used for optimistic toggle UI (and to roll it back on a failed save).
 * Every other row, including unrelated categories, is left byte-identical;
 * a key that doesn't exist anywhere is a no-op copy.
 */
export function withUpdatedSettingValue(
  settings: SettingsByCategory | null,
  key: string,
  value: string
): SettingsByCategory | null {
  if (!settings) return settings;
  const next: SettingsByCategory = {};
  for (const [category, rows] of Object.entries(settings)) {
    next[category] = rows.map((row) => (row.key === key ? { ...row, value } : row));
  }
  return next;
}

export type GoogleCalendarStatus = "connected" | "needs-reconnect" | "error";

/**
 * Classifies a `/api/calendar/today` response into the Google Calendar
 * integration row's status — reusing the same reauth signal every
 * Google-backed route already emits (src/lib/google-reauth-response.ts)
 * rather than inventing a second "is Google connected" check.
 */
export function googleCalendarStatusFromResponse(ok: boolean, body: unknown): GoogleCalendarStatus {
  if (ok) return "connected";
  const code =
    body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  return code === GOOGLE_REAUTH_CODE ? "needs-reconnect" : "error";
}
