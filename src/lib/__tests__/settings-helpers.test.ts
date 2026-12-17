import { describe, it, expect } from "vitest";
import {
  findSettingValue,
  isSettingPresent,
  parseBooleanSetting,
  isIntegrationConnected,
  withUpdatedSettingValue,
  googleCalendarStatusFromResponse,
  ZOOM_KEYS,
  type SettingsByCategory,
} from "@/lib/settings-helpers";

/** Fixture shaped like a real GET /api/settings response — categories
 * matching the live seed (src/lib/settings.ts), not the "general.…"
 * shorthand used to brief this screen, to prove key-only lookup doesn't
 * care which category a key actually lives under. */
const FIXTURE: SettingsByCategory = {
  email: [{ key: "email_from_name", value: "Arturo Natella" }],
  booking: [{ key: "default_booking_link", value: "cal.amaru.co/arturo" }],
  ai: [
    { key: "assistant_memory_enabled", value: "true" },
    { key: "assistant_voice_control_enabled", value: "false" },
  ],
  hubspot: [
    { key: "hubspot_access_token", value: "••••abcd" },
    { key: "hubspot_portal_id", value: "12345" },
  ],
  fireflies: [{ key: "fireflies_api_key", value: "" }],
  zoom: [
    { key: "zoom_client_id", value: "" },
    { key: "zoom_client_secret", value: "" },
    { key: "zoom_account_id", value: "" },
  ],
};

describe("findSettingValue", () => {
  it("finds a key nested in a named category", () => {
    expect(findSettingValue(FIXTURE, "email_from_name")).toBe("Arturo Natella");
  });

  it("finds a key regardless of which category it lives under", () => {
    expect(findSettingValue(FIXTURE, "assistant_memory_enabled")).toBe("true");
  });

  it("returns undefined for a key that isn't present anywhere", () => {
    expect(findSettingValue(FIXTURE, "does_not_exist")).toBeUndefined();
  });

  it("returns undefined for null/undefined settings without throwing", () => {
    expect(findSettingValue(null, "email_from_name")).toBeUndefined();
    expect(findSettingValue(undefined, "email_from_name")).toBeUndefined();
  });

  it("distinguishes an existing-but-empty value from a missing key", () => {
    expect(findSettingValue(FIXTURE, "fireflies_api_key")).toBe("");
    expect(findSettingValue(FIXTURE, "fireflies_api_key")).not.toBeUndefined();
  });
});

describe("isSettingPresent", () => {
  it("is false for undefined, null, empty, and whitespace-only", () => {
    expect(isSettingPresent(undefined)).toBe(false);
    expect(isSettingPresent(null)).toBe(false);
    expect(isSettingPresent("")).toBe(false);
    expect(isSettingPresent("   ")).toBe(false);
  });

  it("is true for a real value, including a masked secret", () => {
    expect(isSettingPresent("12345")).toBe(true);
    expect(isSettingPresent("••••abcd")).toBe(true);
  });
});

describe("parseBooleanSetting", () => {
  it("reads 'true' (any case/whitespace) as on", () => {
    expect(parseBooleanSetting("true", false)).toBe(true);
    expect(parseBooleanSetting("TRUE", false)).toBe(true);
    expect(parseBooleanSetting(" true ", false)).toBe(true);
  });

  it("reads anything else as off", () => {
    expect(parseBooleanSetting("false", true)).toBe(false);
    expect(parseBooleanSetting("1", true)).toBe(false);
    expect(parseBooleanSetting("", true)).toBe(false);
  });

  it("falls back when the key is missing (undefined), not when it's empty", () => {
    expect(parseBooleanSetting(undefined, true)).toBe(true);
    expect(parseBooleanSetting(undefined, false)).toBe(false);
  });
});

describe("isIntegrationConnected", () => {
  it("is true when every required key is present", () => {
    expect(isIntegrationConnected(FIXTURE, ["hubspot_access_token", "hubspot_portal_id"])).toBe(true);
  });

  it("is false when any required key is empty", () => {
    expect(isIntegrationConnected(FIXTURE, ZOOM_KEYS)).toBe(false);
  });

  it("is false when a required key is entirely missing from the payload", () => {
    expect(isIntegrationConnected(FIXTURE, ["not_a_real_key"])).toBe(false);
  });

  it("is vacuously true for an empty key list", () => {
    expect(isIntegrationConnected(FIXTURE, [])).toBe(true);
  });

  it("handles null settings (still loading) as not connected", () => {
    expect(isIntegrationConnected(null, ["hubspot_access_token"])).toBe(false);
  });
});

describe("withUpdatedSettingValue", () => {
  it("replaces only the matching key's value", () => {
    const next = withUpdatedSettingValue(FIXTURE, "assistant_voice_control_enabled", "true");
    expect(findSettingValue(next, "assistant_voice_control_enabled")).toBe("true");
  });

  it("leaves every other row byte-identical", () => {
    const next = withUpdatedSettingValue(FIXTURE, "assistant_voice_control_enabled", "true");
    expect(findSettingValue(next, "assistant_memory_enabled")).toBe("true");
    expect(findSettingValue(next, "email_from_name")).toBe("Arturo Natella");
    expect(next?.hubspot).toEqual(FIXTURE.hubspot);
  });

  it("does not mutate the original object", () => {
    const before = JSON.stringify(FIXTURE);
    withUpdatedSettingValue(FIXTURE, "assistant_voice_control_enabled", "true");
    expect(JSON.stringify(FIXTURE)).toBe(before);
  });

  it("is a no-op copy when the key doesn't exist anywhere", () => {
    const next = withUpdatedSettingValue(FIXTURE, "nope", "true");
    expect(next).toEqual(FIXTURE);
  });

  it("passes null through unchanged", () => {
    expect(withUpdatedSettingValue(null, "email_from_name", "x")).toBeNull();
  });
});

describe("googleCalendarStatusFromResponse", () => {
  it("is 'connected' whenever the response was ok, regardless of body", () => {
    expect(googleCalendarStatusFromResponse(true, null)).toBe("connected");
    expect(googleCalendarStatusFromResponse(true, [{ id: "evt1" }])).toBe("connected");
  });

  it("is 'needs-reconnect' when the body carries the Google reauth code", () => {
    expect(
      googleCalendarStatusFromResponse(false, { error: "expired", code: "GOOGLE_REAUTH_REQUIRED" })
    ).toBe("needs-reconnect");
  });

  it("is 'error' for any other failure body", () => {
    expect(googleCalendarStatusFromResponse(false, { error: "Failed to fetch calendar" })).toBe(
      "error"
    );
    expect(googleCalendarStatusFromResponse(false, null)).toBe("error");
    expect(googleCalendarStatusFromResponse(false, "not json")).toBe("error");
  });
});

/* Regression: HubSpot reported "Not connected" while it demonstrably worked.
   Two causes, both fatal to deriving status from GET /api/settings:
     1. hubspot_portal_id is OPTIONAL (deep links only) yet was required, and
     2. the token may come from process.env.HUBSPOT_ACCESS_TOKEN, which the
        settings payload cannot see at all.
   Settings now asks GET /api/integrations/hubspot instead. These tests pin the
   shape of the trap so a future "just presence-check the keys" cannot return. */
describe("integration status must not be derived from optional/env-backed keys", () => {
  it("a present token with an EMPTY optional key would wrongly read as disconnected", () => {
    const realWorld: SettingsByCategory = {
      hubspot: [
        { key: "hubspot_access_token", value: "\u2022\u2022\u2022\u2022abcd" },
        { key: "hubspot_portal_id", value: "" }, // optional — deep links only
      ],
    };
    expect(
      isIntegrationConnected(realWorld, ["hubspot_access_token", "hubspot_portal_id"])
    ).toBe(false); // <- the bug
    expect(isIntegrationConnected(realWorld, ["hubspot_access_token"])).toBe(true);
  });

  it("an env-only credential is invisible to the settings payload", () => {
    const envOnly: SettingsByCategory = {
      hubspot: [{ key: "hubspot_access_token", value: "" }],
    };
    // Server-side isHubSpotConfigured() would say true (env fallback); the
    // payload says false. Hence: ask the server, never the payload.
    expect(isIntegrationConnected(envOnly, ["hubspot_access_token"])).toBe(false);
  });
});
