import { describe, it, expect } from "vitest";
import {
  CHAT_SUGGESTED_CHIPS,
  getChipPrompt,
  deriveVoiceDotState,
} from "@/lib/chat-helpers";

describe("CHAT_SUGGESTED_CHIPS", () => {
  it("offers stable prompts that do not imply an unnamed external action", () => {
    expect(CHAT_SUGGESTED_CHIPS.map((c) => c.label)).toEqual([
      "Plan the rest of today",
      "Review open tasks",
      "Find me 30 minutes tomorrow",
    ]);
    expect(CHAT_SUGGESTED_CHIPS.map((c) => c.label)).not.toContain("Send it");
  });

  it("gives only the first chip the ember tone; the rest are ghost", () => {
    const [first, ...rest] = CHAT_SUGGESTED_CHIPS;
    expect(first.tone).toBe("ember");
    for (const chip of rest) {
      expect(chip.tone).toBe("ghost");
    }
  });

  it("every chip has non-empty, distinct ids and non-empty prompts", () => {
    const ids = CHAT_SUGGESTED_CHIPS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const chip of CHAT_SUGGESTED_CHIPS) {
      expect(chip.id.trim().length).toBeGreaterThan(0);
      expect(chip.prompt.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("getChipPrompt", () => {
  it("resolves every known chip id to its prompt", () => {
    for (const chip of CHAT_SUGGESTED_CHIPS) {
      expect(getChipPrompt(chip.id)).toBe(chip.prompt);
    }
  });

  it("returns undefined for an unknown id rather than throwing or guessing", () => {
    expect(getChipPrompt("not-a-real-chip")).toBeUndefined();
    expect(getChipPrompt("")).toBeUndefined();
  });
});

describe("deriveVoiceDotState", () => {
  it("is 'offline' when the voice server is unreachable, regardless of the mute preference", () => {
    expect(deriveVoiceDotState({ available: false, enabled: true })).toBe("offline");
    expect(deriveVoiceDotState({ available: false, enabled: false })).toBe("offline");
  });

  it("is 'muted' when reachable but the person turned it off", () => {
    expect(deriveVoiceDotState({ available: true, enabled: false })).toBe("muted");
  });

  it("is 'live' only when reachable and enabled", () => {
    expect(deriveVoiceDotState({ available: true, enabled: true })).toBe("live");
  });

  it("offline always wins over enabled — never reports 'live' for an unreachable server", () => {
    expect(deriveVoiceDotState({ available: false, enabled: true })).not.toBe("live");
  });
});
