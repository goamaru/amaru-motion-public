"use client";

import { type ReactNode, type Ref } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE, SLIDE_TABS } from "@/lib/motion";

/**
 * Transitions center-pane tab content. The incoming tab mounts in parallel
 * (mode="popLayout") so heavy tabs (email/command) keep today's time-to-content —
 * no exit-then-refetch serialization. An opaque surface prevents the prior tab
 * from showing through while the incoming screen becomes ready.
 */
export function ViewTransition({ k, children }: { k: string; children: ReactNode }) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      <TransitionFrame key={k} view={k}>{children}</TransitionFrame>
    </AnimatePresence>
  );
}

function TransitionFrame({ view, children, ref }: { view: string; children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  const { reduced } = useMotionProfile();
  const present = useIsPresent();
  const slide = !reduced && SLIDE_TABS.has(view);

  return (
      <motion.div
        ref={ref}
        inert={!present}
        aria-hidden={!present || undefined}
        style={{ pointerEvents: present ? "auto" : "none" }}
        className="h-full w-full bg-[var(--ink)]"
        initial={{ opacity: 1, y: slide ? 8 : 0 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: slide ? -8 : 0 }}
        transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
      >
        {children}
      </motion.div>
  );
}
