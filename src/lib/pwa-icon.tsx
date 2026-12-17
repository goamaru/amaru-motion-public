import { ImageResponse } from "next/og";
import {
  AMARU_LOGO_PATHS,
  AMARU_LOGO_RED,
  AMARU_LOGO_TRANSFORM,
  AMARU_LOGO_VIEWBOX,
} from "./amaru-logo-paths";

const BACKGROUND = "#09090B";
// Logo height as a share of the icon. This keeps all of it inside the middle
// circle (80% of the icon wide) that phones never crop when they mask icons.
const LOGO_SHARE = 0.56;
const [, , LOGO_WIDTH, LOGO_HEIGHT] = AMARU_LOGO_VIEWBOX.split(" ").map(Number);

export function createPwaIconResponse(size: number) {
  const logoHeight = Math.round(size * LOGO_SHARE);
  const logoWidth = Math.round((logoHeight * LOGO_WIDTH) / LOGO_HEIGHT);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: BACKGROUND,
        }}
      >
        <svg width={logoWidth} height={logoHeight} viewBox={AMARU_LOGO_VIEWBOX}>
          <g transform={AMARU_LOGO_TRANSFORM} fill={AMARU_LOGO_RED}>
            {AMARU_LOGO_PATHS.map((d, index) => (
              <path key={`logo-${index}`} d={d} />
            ))}
          </g>
        </svg>
      </div>
    ),
    {
      width: size,
      height: size,
    }
  );
}
