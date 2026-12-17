import type { Variants, Transition } from "motion/react";

// Cinematic easings (cubic-bezier). Tween only.
export const EASE = {
  ember: [0.22, 1, 0.36, 1] as [number, number, number, number], // expo-out
  emberInOut: [0.65, 0, 0.35, 1] as [number, number, number, number],
};

// Springs for continuous/interactive motion. No overshoot.
export const SPRING: Record<"gentle" | "soft", Transition> = {
  gentle: { type: "spring", stiffness: 120, damping: 20, mass: 1 },
  soft: { type: "spring", stiffness: 90, damping: 18, mass: 1 },
};

export const DUR = { fast: 0.2, base: 0.32, slow: 0.5, cinematic: 0.8 } as const;

// Full-motion variants
export const fadeRise: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: DUR.base, ease: EASE.ember } },
};
export const scaleIn: Variants = {
  hidden: { opacity: 0, scale: 0.98 },
  show: { opacity: 1, scale: 1, transition: { duration: DUR.base, ease: EASE.ember } },
};
export const staggerContainer = (stagger = 0.06, delayChildren = 0.04): Variants => ({
  hidden: {},
  show: { transition: { staggerChildren: stagger, delayChildren } },
});

// Reduced-motion variants — opacity only, no transform, no stagger.
export const FADE_ONLY: Variants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: DUR.fast } },
};
export const scaleInReduced: Variants = FADE_ONLY;
export const staggerContainerReduced = (): Variants => ({
  hidden: {},
  show: { transition: { staggerChildren: 0, delayChildren: 0 } },
});

// Tab order for directional tab transitions. MUST match top-bar NAV_ITEMS order.
// Only the standalone centered-column tabs (briefing/projects/chat/holds/onboarding/settings) slide.
export const TAB_ORDER = ["briefing", "command", "email", "projects", "chat", "holds", "onboarding", "settings"] as const;
export const SLIDE_TABS = new Set<string>(["briefing", "projects", "chat", "holds", "onboarding", "settings"]);
