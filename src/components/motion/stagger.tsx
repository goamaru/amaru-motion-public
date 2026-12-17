"use client";

import type { ReactNode } from "react";
import { motion } from "motion/react";
import { useMotionProfile } from "@/lib/use-motion-profile";

export function Stagger({ children, className }: { children: ReactNode; className?: string }) {
  const { staggerContainer } = useMotionProfile();
  return (
    <motion.div className={className} variants={staggerContainer()} initial="hidden" animate="show">
      {children}
    </motion.div>
  );
}

// Child of <Stagger>. Inherits hidden/show propagation from the parent — no initial/animate here.
export function StaggerItem({ children, className }: { children: ReactNode; className?: string }) {
  const { fadeRise } = useMotionProfile();
  return (
    <motion.div className={className} variants={fadeRise}>
      {children}
    </motion.div>
  );
}
