"use client";

import { useReducedMotion } from "motion/react";
import {
  fadeRise,
  scaleIn,
  staggerContainer,
  FADE_ONLY,
  scaleInReduced,
  staggerContainerReduced,
} from "./motion";

/**
 * Single gate for reduced motion. Every motion primitive consults this so the
 * reduced path is enforced structurally, not per-component.
 */
export function useMotionProfile() {
  const reduced = useReducedMotion();
  return {
    reduced: !!reduced,
    fadeRise: reduced ? FADE_ONLY : fadeRise,
    scaleIn: reduced ? scaleInReduced : scaleIn,
    staggerContainer: reduced ? staggerContainerReduced : staggerContainer,
  } as const;
}
