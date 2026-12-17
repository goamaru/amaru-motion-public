import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AMARU_LOGO_PATHS,
  AMARU_LOGO_RED,
  AMARU_LOGO_TRANSFORM,
  AMARU_LOGO_VIEWBOX,
} from "./amaru-logo-paths";

describe("amaru-logo-paths", () => {
  it("draws the same logo as public/amaru-logo.svg", () => {
    const svg = readFileSync(new URL("../../public/amaru-logo.svg", import.meta.url), "utf8");
    const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((match) =>
      match[1].replace(/\s+/g, " ").trim()
    );

    expect(AMARU_LOGO_PATHS).toEqual(paths);
    expect(svg).toContain(`viewBox="${AMARU_LOGO_VIEWBOX}"`);
    expect(svg).toContain(`transform="${AMARU_LOGO_TRANSFORM}"`);
    expect(svg).toContain(`fill="${AMARU_LOGO_RED}"`);
  });
});
