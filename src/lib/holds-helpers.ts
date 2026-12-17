/**
 * Pure display helpers for the Holds screen's expiry column. No React, no
 * I/O — the design's rule is "amber marks a hold expiring within a day"
 * (docs/design-handoff/v5-platform/README.md, screen 6). Each function
 * accepts an optional `now` (ms epoch) so tests can pin the clock instead
 * of racing the real one; call sites omit it and get `Date.now()`.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * True when a hold expires within 24h of `now` — including holds whose
 * expiry has already passed. This is what decides the row's amber colour
 * + dot; anything 24h or further out stays muted with no dot.
 */
export function isHoldExpiringSoon(expiresAt: string | null, now: number = Date.now()): boolean {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() - now < DAY_MS;
}

/**
 * Humanised countdown to a hold's expiry: "in 45m", "in 6h", "in 2d".
 * Returns "expired" once the deadline has passed (including the instant it
 * passes) and "no expiry" when the hold has none set.
 */
export function formatHoldExpiry(expiresAt: string | null, now: number = Date.now()): string {
  if (!expiresAt) return "no expiry";

  const diffMs = new Date(expiresAt).getTime() - now;
  if (diffMs <= 0) return "expired";

  const hours = diffMs / HOUR_MS;
  if (hours < 1) return `in ${Math.max(1, Math.round(diffMs / MINUTE_MS))}m`;
  if (hours < 24) return `in ${Math.round(hours)}h`;
  return `in ${Math.round(hours / 24)}d`;
}

/**
 * The row's full right-aligned label, ready to render as-is: "Expires in
 * 6h" / "Expired" / "No expiry set".
 */
export function holdExpiryLabel(expiresAt: string | null, now: number = Date.now()): string {
  const text = formatHoldExpiry(expiresAt, now);
  if (text === "expired") return "Expired";
  if (text === "no expiry") return "No expiry set";
  return `Expires ${text}`;
}
