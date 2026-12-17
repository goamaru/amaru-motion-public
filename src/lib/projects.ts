// src/lib/projects.ts
import { daysFromToday } from './date-utils';

/** Priority labels for project context */
export const PRIORITY_LABELS_LONG: Record<number, string> = {
  1: 'Urgent',
  2: 'High',
  3: 'Medium',
  4: 'Low',
};

/** Health status display config — matches mockup color scheme exactly */
export const HEALTH_CONFIG = {
  on_track: {
    label: 'On Track',
    color: 'green',
    dotClass: 'bg-green-400',
    textClass: 'text-[#dcfce7]',
    bgClass: 'bg-[rgba(74,222,128,0.1)] border-[rgba(74,222,128,0.16)]',
    countdownClass: 'text-[#dcfce7]',
    gradientClass: 'from-[rgba(74,222,128,0.85)] to-[rgba(74,222,128,0.18)]',
  },
  at_risk: {
    label: 'At Risk',
    color: 'amber',
    dotClass: 'bg-yellow-400',
    textClass: 'text-[#fef3c7]',
    bgClass: 'bg-[rgba(250,204,21,0.11)] border-[rgba(250,204,21,0.18)]',
    countdownClass: 'text-[#fef3c7]',
    gradientClass: 'from-[rgba(250,204,21,0.85)] to-[rgba(250,204,21,0.18)]',
  },
  behind: {
    label: 'Behind',
    color: 'red',
    dotClass: 'bg-red-400',
    textClass: 'text-[#fee2e2]',
    bgClass: 'bg-[rgba(248,113,113,0.11)] border-[rgba(248,113,113,0.18)]',
    countdownClass: 'text-[#fee2e2]',
    gradientClass: 'from-[rgba(248,113,113,0.85)] to-[rgba(248,113,113,0.18)]',
  },
} as const;

/** Compute raw days until deadline (positive = future, negative = overdue) */
export function daysUntil(deadline: string): number {
  return daysFromToday(deadline);
}

/** Plain-language deadline label, including today and overdue work. */
export function formatCountdown(deadline: string): string {
  const days = daysUntil(deadline);
  if (days === 0) return "Due today";
  const unit = Math.abs(days) === 1 ? "day" : "days";
  return days < 0 ? `${Math.abs(days)} ${unit} overdue` : `${days} ${unit} left`;
}
