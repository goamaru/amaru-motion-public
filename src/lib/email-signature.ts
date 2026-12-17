/**
 * Shared email-signature store — localStorage-backed, single source of truth
 * for "what gets appended to outgoing mail." Originally lived inline in
 * email-inbox.tsx (composer/reply/forward bodies); pulled out here so the
 * Settings screen's Signature row (docs/design-handoff/v5-platform/README.md,
 * screen 8) can read and write the exact same value instead of inventing a
 * second store. Both call sites import from here — there is only ever one
 * signature.
 */

export const SIGNATURE_STORAGE_KEY = "amaru-motion-email-signature";

export const DEFAULT_SIGNATURE = `Arturo Natella
Amaru
arturo@goamaru.com`;

export function loadSignature(): string {
  if (typeof window === "undefined") return DEFAULT_SIGNATURE;
  try {
    return window.localStorage.getItem(SIGNATURE_STORAGE_KEY) ?? DEFAULT_SIGNATURE;
  } catch {
    return DEFAULT_SIGNATURE;
  }
}

export function saveSignature(sig: string): void {
  try {
    window.localStorage.setItem(SIGNATURE_STORAGE_KEY, sig);
  } catch {
    // localStorage unavailable — non-fatal
  }
}
