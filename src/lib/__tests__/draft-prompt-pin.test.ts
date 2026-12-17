import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/calendar-busy", () => ({ getOpenSlotsForDay: vi.fn(), getSchedulingTimeZone: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn() }));

import { buildSystemPrompt } from "@/lib/draft-prompt";
import { PIN_CASES, PIN_NOW } from "./fixtures/draft-prompt-pin-inputs";

// What buildSystemPrompt printed for each input at ef54a67, before the one-writer work.
const printedThen: Record<string, string> = JSON.parse(readFileSync("src/lib/__tests__/fixtures/draft-prompt-pin.json", "utf8"));

describe("today's prompt, byte for byte as before the one-writer work", () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(PIN_NOW));
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it("pins every input", () => {
    expect(Object.keys(printedThen).sort()).toEqual(PIN_CASES.map((pinCase) => pinCase.name).sort());
  });

  for (const pinCase of PIN_CASES) {
    it(`is unchanged for ${pinCase.name}`, () => {
      expect(buildSystemPrompt(pinCase.context, pinCase.facts, pinCase.instruction)).toBe(printedThen[pinCase.name]);
    });
  }
});
