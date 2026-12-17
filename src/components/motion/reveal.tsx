"use client";

import type { ReactNode } from "react";
import { motion } from "motion/react";
import { useMotionProfile } from "@/lib/use-motion-profile";

export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const { fadeRise } = useMotionProfile();
  return (
    <motion.div className={className} variants={fadeRise} initial="hidden" animate="show">
      {children}
    </motion.div>
  );
}
