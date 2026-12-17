import { timingSafeEqual } from "node:crypto";

/** Constant-time secret comparison; false on empty or length-mismatch. */
export function secretsMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
