/**
 * KITT's "am I allowed to speak" preference — a person-level mute toggle,
 * independent of whether the voice server is actually reachable
 * (`/api/kitt/speak` GET; see `checkKittVoiceHealth` in `src/lib/kitt-voice.ts`).
 *
 * Persisted to localStorage under one shared key so the preference is the
 * same real state everywhere it's shown — Command's KITT rail
 * (`left-sidebar.tsx`) and the standalone Chat screen's composer VOICE dot
 * (`chat-screen.tsx`) both read/write this, so muting in one is muted in the
 * other the next time either mounts. Extracted out of `left-sidebar.tsx`
 * verbatim (same key, same default-true-when-unset behaviour) rather than
 * duplicated, so there is exactly one place that can get this wrong.
 */

export const VOICE_ENABLED_STORAGE_KEY = "amaru-motion-kitt-voice-enabled";

/** Defaults to enabled when unset (first run) or when localStorage/SSR isn't available. */
export function loadVoiceEnabledPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const stored = window.localStorage.getItem(VOICE_ENABLED_STORAGE_KEY);
    return stored === null ? true : stored === "true";
  } catch {
    return true;
  }
}

export function persistVoiceEnabledPreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(VOICE_ENABLED_STORAGE_KEY, String(enabled));
  } catch {
    // non-fatal — the preference just won't survive a reload
  }
}
