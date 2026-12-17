/** Display-only helpers for the Command view. Pure; no React, no I/O. */

/**
 * The only colours a Command event may ever paint with.
 *
 * Ledger allows one warm accent (ember) plus a small semantic set. Two
 * families are deliberately absent from the codomain:
 *   - purple / indigo / violet — not in the language at all. Google's own
 *     event palette has three (Lavender, Grape, Blueberry); they get remapped.
 *   - orange (#F6A765) — reserved for the HubSpot integration.
 *
 * These hexes mirror the tokens in globals.css (--blue, --green, --amber,
 * --wb-accent). They are repeated here because this module has to stay pure
 * and testable — it cannot read CSS custom properties. The values are handed
 * back to the TSX as a single `--cmd-evc` custom property, so the components
 * themselves still hardcode no colour.
 */
export const LEDGER_EVENT_COLORS = {
  blue: "#7EA6F0", // --blue      · calm / secondary / the default
  blueLight: "#9FBEF5", //         · pale blue
  green: "#4ADE80", // --green     · healthy / on-track
  amber: "#E3B34E", // --amber     · attention / expiry
  ember: "#E15B54", // --wb-accent · the one warm accent
} as const;

export type LedgerEventColor =
  (typeof LEDGER_EVENT_COLORS)[keyof typeof LEDGER_EVENT_COLORS];

/** Blue is the quiet default: an event with no colour carries no meaning. */
export const DEFAULT_EVENT_COLOR: LedgerEventColor = LEDGER_EVENT_COLORS.blue;

/**
 * Google Calendar's 11 event colourIds → the nearest Ledger colour.
 *
 * Total by construction: every id Google can send has an entry, and anything
 * else (absent, unknown, junk) falls back to DEFAULT_EVENT_COLOR. The user's
 * colour *choice* survives — it is just expressed in our palette instead of
 * Google's, so a "Grape" event reads as blue rather than punching a violet
 * hole through the screen.
 */
// A Map, not an object literal: a plain-object lookup would resolve keys like
// "__proto__" up the prototype chain and hand back something that is not a
// colour at all.
const GOOGLE_COLOR_ID_TO_LEDGER: ReadonlyMap<string, LedgerEventColor> = new Map([
  ["1", LEDGER_EVENT_COLORS.blueLight], // Lavender  — pale violet-blue → pale blue
  ["2", LEDGER_EVENT_COLORS.green], //     Sage
  ["3", LEDGER_EVENT_COLORS.blue], //      Grape     — purple is never emitted
  ["4", LEDGER_EVENT_COLORS.ember], //     Flamingo  — salmon red, ember's own family
  ["5", LEDGER_EVENT_COLORS.amber], //     Banana
  ["6", LEDGER_EVENT_COLORS.ember], //     Tangerine — red-orange; orange is HubSpot's
  ["7", LEDGER_EVENT_COLORS.blue], //      Peacock
  ["8", LEDGER_EVENT_COLORS.blue], //      Graphite  — neutral → the quiet default
  ["9", LEDGER_EVENT_COLORS.blue], //      Blueberry — indigo is never emitted
  ["10", LEDGER_EVENT_COLORS.green], //    Basil
  ["11", LEDGER_EVENT_COLORS.ember], //    Tomato
]);

/** Every colourId Google Calendar can send on an event. */
export const GOOGLE_COLOR_IDS: readonly string[] = [
  ...GOOGLE_COLOR_ID_TO_LEDGER.keys(),
];

export interface ColorableEvent {
  colorId?: string;
  summary?: string;
}

/**
 * The Ledger colour for an event.
 *
 * 1. An explicit Google colourId wins — that is the user saying "this one is
 *    different", and that information is worth keeping.
 * 2. Otherwise a hold reads amber, matching "amber = attention / expiry"
 *    everywhere else in the app (the Briefing's hold tick, the Holds screen).
 * 3. Otherwise blue — the calm default.
 */
export function getLedgerEventColor(event: ColorableEvent): LedgerEventColor {
  const mapped = event.colorId
    ? GOOGLE_COLOR_ID_TO_LEDGER.get(event.colorId)
    : undefined;
  if (mapped) return mapped;
  if (/\bhold\b/i.test(event.summary ?? "")) return LEDGER_EVENT_COLORS.amber;
  return DEFAULT_EVENT_COLOR;
}

/* ─── KITT's voice line ──────────────────────────── */

export interface KittLineSegment {
  text: string;
  /** True when this segment is a clock time, which the source sets in ember. */
  isTime: boolean;
}

// "1:00", "9:30 AM", "11:52 a.m." — a clock time, not a bare number. The
// meridiem is matched as a whole ("AM" or "a.m."), never letter-by-letter with
// optional dots, or a sentence-ending "." would be swallowed into the time.
const CLOCK_TIME = /\b\d{1,2}:\d{2}(?:\s?(?:[AaPp][Mm]|[AaPp]\.[Mm]\.))?/g;

/**
 * Split KITT's line into plain and clock-time segments so the view can set the
 * times in ember, as the source does ("a clear stretch until **1:00** — …").
 *
 * Concatenating the segments always reproduces the input exactly, so no copy
 * can be dropped on the floor by a regex miss.
 */
export function splitEmberTimes(text: string): KittLineSegment[] {
  const input = text ?? "";
  const segments: KittLineSegment[] = [];
  let cursor = 0;

  for (const match of input.matchAll(CLOCK_TIME)) {
    const start = match.index;
    if (start > cursor) {
      segments.push({ text: input.slice(cursor, start), isTime: false });
    }
    segments.push({ text: match[0], isTime: true });
    cursor = start + match[0].length;
  }

  if (cursor < input.length) {
    segments.push({ text: input.slice(cursor), isTime: false });
  }

  return segments;
}
