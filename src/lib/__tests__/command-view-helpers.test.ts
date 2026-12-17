import { describe, it, expect } from "vitest";
import {
  DEFAULT_EVENT_COLOR,
  GOOGLE_COLOR_IDS,
  LEDGER_EVENT_COLORS,
  getLedgerEventColor,
  splitEmberTimes,
  type LedgerEventColor,
} from "@/lib/command-view-helpers";

const ALLOWED: readonly string[] = Object.values(LEDGER_EVENT_COLORS);

/**
 * Colours the Command view must never paint an event with: Google's three
 * purples, the saturated purples the old hardcoded palette shipped, and the
 * orange that Ledger reserves for HubSpot.
 */
const FORBIDDEN = {
  "Google Lavender": "#7986CB",
  "Google Grape": "#8E24AA",
  "Google Blueberry": "#3F51B5",
  "legacy indigo border": "#818CF8",
  "legacy violet border": "#C084FC",
  "legacy indigo fill": "#312E81",
  "legacy violet fill": "#581C87",
  "HubSpot orange": "#F6A765",
} as const;

/** Rough hue check: flags anything in the violet/indigo arc of the colour wheel. */
function hueOf(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function isPurple(hex: string): boolean {
  const h = hueOf(hex);
  return h >= 240 && h <= 310;
}

describe("getLedgerEventColor — the mapping is total", () => {
  it("maps every colourId Google can send", () => {
    expect(GOOGLE_COLOR_IDS).toEqual([
      "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11",
    ]);

    for (const colorId of GOOGLE_COLOR_IDS) {
      expect(ALLOWED).toContain(getLedgerEventColor({ colorId }));
    }
  });

  it("falls back to the default for an absent, unknown, or junk colourId", () => {
    expect(getLedgerEventColor({})).toBe(DEFAULT_EVENT_COLOR);
    expect(getLedgerEventColor({ colorId: "" })).toBe(DEFAULT_EVENT_COLOR);
    expect(getLedgerEventColor({ colorId: "12" })).toBe(DEFAULT_EVENT_COLOR);
    expect(getLedgerEventColor({ colorId: "0" })).toBe(DEFAULT_EVENT_COLOR);
    expect(getLedgerEventColor({ colorId: "nonsense" })).toBe(DEFAULT_EVENT_COLOR);
    expect(getLedgerEventColor({ colorId: "__proto__" })).toBe(DEFAULT_EVENT_COLOR);
  });

  it("returns a Ledger colour for any input at all", () => {
    const inputs = [
      ...GOOGLE_COLOR_IDS.map((colorId) => ({ colorId })),
      {},
      { colorId: "999" },
      { summary: "Anything" },
      { colorId: "3", summary: "Grape event" },
    ];

    for (const event of inputs) {
      expect(ALLOWED).toContain(getLedgerEventColor(event));
    }
  });
});

describe("getLedgerEventColor — no purple, ever", () => {
  it("never returns a purple for any colourId", () => {
    for (const colorId of GOOGLE_COLOR_IDS) {
      const color = getLedgerEventColor({ colorId });
      expect(isPurple(color), `colourId ${colorId} produced purple ${color}`).toBe(false);
    }
  });

  it("remaps Google's three purples onto blue rather than dropping them", () => {
    // Lavender is pale, so it earns the pale blue; Grape and Blueberry are
    // saturated, so they take the standard blue. None stay violet.
    expect(getLedgerEventColor({ colorId: "1" })).toBe(LEDGER_EVENT_COLORS.blueLight);
    expect(getLedgerEventColor({ colorId: "3" })).toBe(LEDGER_EVENT_COLORS.blue);
    expect(getLedgerEventColor({ colorId: "9" })).toBe(LEDGER_EVENT_COLORS.blue);
  });

  it("never emits a forbidden colour", () => {
    const produced = new Set<LedgerEventColor>([
      ...GOOGLE_COLOR_IDS.map((colorId) => getLedgerEventColor({ colorId })),
      getLedgerEventColor({}),
      getLedgerEventColor({ summary: "Hold — Sarah K." }),
    ]);

    for (const [name, hex] of Object.entries(FORBIDDEN)) {
      expect([...produced], `${name} (${hex}) leaked into the palette`).not.toContain(hex);
    }
  });

  it("keeps HubSpot's orange out of the palette entirely", () => {
    expect(ALLOWED).not.toContain(FORBIDDEN["HubSpot orange"]);
    // Tangerine is red-orange, so it lands on ember, not on HubSpot's orange.
    expect(getLedgerEventColor({ colorId: "6" })).toBe(LEDGER_EVENT_COLORS.ember);
  });
});

describe("getLedgerEventColor — meaning survives the remap", () => {
  it("keeps Google's warm reds warm", () => {
    expect(getLedgerEventColor({ colorId: "4" })).toBe(LEDGER_EVENT_COLORS.ember); // Flamingo
    expect(getLedgerEventColor({ colorId: "11" })).toBe(LEDGER_EVENT_COLORS.ember); // Tomato
  });

  it("keeps Google's greens green and its yellow amber", () => {
    expect(getLedgerEventColor({ colorId: "2" })).toBe(LEDGER_EVENT_COLORS.green); // Sage
    expect(getLedgerEventColor({ colorId: "10" })).toBe(LEDGER_EVENT_COLORS.green); // Basil
    expect(getLedgerEventColor({ colorId: "5" })).toBe(LEDGER_EVENT_COLORS.amber); // Banana
  });

  it("reads an uncoloured hold as amber, matching the Briefing and Holds screens", () => {
    expect(getLedgerEventColor({ summary: "Hold — Sarah K." })).toBe(LEDGER_EVENT_COLORS.amber);
    expect(getLedgerEventColor({ summary: "tentative hold" })).toBe(LEDGER_EVENT_COLORS.amber);
    // "Household" is not a hold.
    expect(getLedgerEventColor({ summary: "Household admin" })).toBe(DEFAULT_EVENT_COLOR);
  });

  it("lets an explicit colourId beat the hold heuristic", () => {
    expect(getLedgerEventColor({ colorId: "2", summary: "Hold — Sarah K." })).toBe(
      LEDGER_EVENT_COLORS.green
    );
  });
});

describe("splitEmberTimes", () => {
  it("pulls the clock time out so the view can set it in ember", () => {
    expect(splitEmberTimes("You've a clear stretch until 1:00 — a good window.")).toEqual([
      { text: "You've a clear stretch until ", isTime: false },
      { text: "1:00", isTime: true },
      { text: " — a good window.", isTime: false },
    ]);
  });

  it("handles meridiems and several times in one line", () => {
    expect(splitEmberTimes("Standup 9:30 AM, then Discovery at 10:30 AM.")).toEqual([
      { text: "Standup ", isTime: false },
      { text: "9:30 AM", isTime: true },
      { text: ", then Discovery at ", isTime: false },
      { text: "10:30 AM", isTime: true },
      { text: ".", isTime: false },
    ]);
  });

  it("leaves a line with no time untouched", () => {
    expect(splitEmberTimes("No urgent blockers right now.")).toEqual([
      { text: "No urgent blockers right now.", isTime: false },
    ]);
  });

  it("returns nothing for an empty line", () => {
    expect(splitEmberTimes("")).toEqual([]);
  });

  it("never drops copy — the segments always rebuild the input", () => {
    const lines = [
      "You've a clear stretch until 1:00 — a good window to send Sarah's proposal.",
      "Your first call is \"Team Standup\" at 9:00 AM. Good window for deep work.",
      "3 tasks still active today.",
      "11:52 AM",
      "",
      "Ratio 4:3 is not 4:30 but 4:30 is.",
    ];

    for (const line of lines) {
      expect(splitEmberTimes(line).map((s) => s.text).join("")).toBe(line);
    }
  });
});
