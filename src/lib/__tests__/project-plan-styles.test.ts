import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../../app/project-plan.css", import.meta.url), "utf8");

type Rgb = number[];
const hex = (value: string): Rgb => {
  const full = value.length === 4 ? value.replace(/[0-9a-f]/gi, "$&$&").slice(1) : value.slice(1);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
};
const mix = (a: Rgb, b: Rgb, share: number) => a.map((c, i) => c * share + b[i] * (1 - share));
const WHITE = hex("#ffffff");

/** A colour as the stylesheet writes it: #hex, or color-mix(in srgb, #a N%, #b). */
function colour(value: string): Rgb {
  const mixed = value.match(/color-mix\(in srgb, (#[0-9a-f]+) (\d+)%, (#[0-9a-f]+)\)/i);
  if (mixed) return mix(hex(mixed[1]), hex(mixed[3]), Number(mixed[2]) / 100);
  return hex(value.trim());
}
function luminance(rgb: Rgb) {
  const [r, g, b] = rgb.map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
/** One tone's custom properties, from the rule whose selector is exactly `selector`. */
function tone(selector: string): Record<string, string> {
  const body = styles.match(new RegExp(`^${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`, "m"))?.[1] ?? "";
  return Object.fromEntries([...body.matchAll(/(--pp-[\w-]+): ([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

const TONES = ["on_track", "attention", "action", "upcoming", "complete"];

describe("Project status colours", () => {
  // The approved pills: the hue at 32% over the panel, opaque, so gridlines don't show through.
  it("fills dark pills with the approved hues at 32% over #101110", () => {
    const hues: Record<string, string> = { on_track: "#7bd59a", attention: "#f1cc58", action: "#f07870", upcoming: "#8aaff2" };
    for (const [name, hue] of Object.entries(hues)) {
      expect(tone(`.dark .pp-tone-${name}`)["--pp-fill"]).toBe(`color-mix(in srgb, ${hue} 32%, #101110)`);
    }
    expect(tone(".dark .pp-tone-complete")).toMatchObject({ "--pp-fill": "#293026", "--pp-c": "#c4ceba" });
    expect(tone(".dark .pp-tone-upcoming")["--pp-c"]).toBe("#b7d0ff");
  });

  it("keeps every pill's words at 4.5:1 or better on its fill, light and dark", () => {
    for (const name of TONES) {
      for (const selector of [`.pp-tone-${name}`, `.dark .pp-tone-${name}`]) {
        const values = tone(selector);
        // Dark text tones are written as a mix with white; the light ones as plain hex.
        const text = values["--pp-c"].startsWith("color-mix")
          ? colour(values["--pp-c"].replace(/, #fff\)$/, ", #ffffff)"))
          : colour(values["--pp-c"]);
        expect(contrast(text, colour(values["--pp-fill"])), selector).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps primary buttons readable in every tone", () => {
    for (const name of TONES) {
      for (const selector of [`.pp-tone-${name}`, `.dark .pp-tone-${name}`]) {
        const values = tone(selector);
        expect(contrast(colour(values["--pp-solid"]), colour(values["--pp-on-solid"])), selector).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(colour("#1d6b40"), WHITE)).toBeGreaterThan(4.5);
  });

  it("moves nothing for people who'd rather not see motion", () => {
    const motion = styles.slice(styles.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(styles.indexOf("@keyframes")).toBeGreaterThan(styles.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(styles.slice(0, styles.indexOf("@media (prefers-reduced-motion: no-preference)"))).not.toMatch(/transition|animation:/);
    expect(motion).toContain("pp-complete");
  });
});
