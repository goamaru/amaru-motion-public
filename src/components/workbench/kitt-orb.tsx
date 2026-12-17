"use client";

import { motion } from "motion/react";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR } from "@/lib/motion";

interface KittOrbProps {
  speaking?: boolean;
  generating?: boolean;
  size?: "xs" | "sm" | "md";
  /** The "KITT" mono label under the orb. Off for the small per-message
   *  avatar in the Chat thread, which sits inline next to a bubble instead. */
  showLabel?: boolean;
  /** The breathing amPulse glow. Off for the small per-message avatar — only
   *  the one "live" orb per screen (Command rail / Chat intro) breathes, per
   *  the source; the avatar next to each KITT bubble is a static badge. */
  showGlow?: boolean;
}

/** box/radius/bar/gap/heights per size, lifted from the v5 source's three
 *  orb instances: the 96px Command rail orb, the 64px Chat intro orb, and
 *  the 30px per-message avatar in the Chat thread. */
const ORB_DIMS = {
  md: { box: 96, radius: 26, bar: 4, gap: 4, heights: [20, 34, 26] },
  sm: { box: 64, radius: 18, bar: 3, gap: 3, heights: [13, 23, 17] },
  xs: { box: 30, radius: 9, bar: 2, gap: 1.5, heights: [6, 11, 8] },
} as const;

/**
 * KITT's orb, per the v5 source: a rounded-square lit from within by a radial
 * ember gradient, three ember bars, and a slow breathing glow (amPulse, 4.5s).
 * There is no inner panel and no blue — the ember *is* the orb.
 *
 * The breathe is CSS (so `prefers-reduced-motion` kills it for free). The bars
 * are JS-animated only while KITT is actually speaking or generating, which is
 * the one thing a user needs to read off the orb at a glance.
 */
export function KittOrb({
  speaking = false,
  generating = false,
  size = "md",
  showLabel = true,
  showGlow = true,
}: KittOrbProps) {
  const { reduced } = useMotionProfile();
  const active = speaking || generating;
  const dims = ORB_DIMS[size];
  const tallest = Math.max(...dims.heights);

  return (
    <div className="cmd-kitt">
      <div
        className={`cmd-orb${active ? " is-speaking" : ""}`}
        style={{ width: dims.box, height: dims.box, borderRadius: dims.radius }}
      >
        {showGlow && <div className="cmd-orb-glow" style={{ borderRadius: dims.radius }} />}

        <div className="cmd-orb-bars" style={{ height: tallest, gap: dims.gap }}>
          {dims.heights.map((height, i) => (
            <motion.span
              key={i}
              className={`cmd-orb-bar${i === 1 ? " b2" : ""}`}
              style={{ width: dims.bar }}
              animate={
                !reduced && active
                  ? {
                      height: speaking
                        ? [height, Math.min(height * 1.6, tallest), height]
                        : [height, height * 1.2, height],
                    }
                  : { height }
              }
              transition={
                !reduced && active
                  ? {
                      duration: (speaking ? 1.2 : 2.5) + i * 0.15,
                      ease: "easeInOut",
                      repeat: Infinity,
                    }
                  : { duration: DUR.fast }
              }
            />
          ))}
        </div>
      </div>

      {showLabel && <div className="cmd-orb-name">KITT</div>}
    </div>
  );
}
