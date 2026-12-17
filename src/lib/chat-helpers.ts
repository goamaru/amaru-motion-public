/**
 * Pure display/behaviour helpers for the standalone Chat screen
 * (`src/components/workbench/chat-screen.tsx`). No React, no I/O.
 */

export interface ChatSuggestedChip {
  id: string;
  label: string;
  /** What clicking the chip puts in the composer — see `getChipPrompt`. */
  prompt: string;
  /** "ember" gets the primary/warm treatment; "ghost" is the quiet default. */
  tone: "ember" | "ghost";
}

/**
 * Stable suggested prompts for the shared conversation. None imply an
 * external mutation without naming its target; a click only prefills the
 * composer so the person can review the wording before sending it to KITT.
 */
export const CHAT_SUGGESTED_CHIPS: readonly ChatSuggestedChip[] = [
  {
    id: "plan-today",
    label: "Plan the rest of today",
    prompt: "Help me prioritize the rest of today.",
    tone: "ember",
  },
  {
    id: "review-tasks",
    label: "Review open tasks",
    prompt: "Review my open tasks and recommend the best next move.",
    tone: "ghost",
  },
  {
    id: "find-30",
    label: "Find me 30 minutes tomorrow",
    prompt: "Find me 30 minutes free tomorrow.",
    tone: "ghost",
  },
] as const;

/** The prompt text a chip prefills, or `undefined` for an unknown id. */
export function getChipPrompt(id: string): string | undefined {
  return CHAT_SUGGESTED_CHIPS.find((chip) => chip.id === id)?.prompt;
}

export type VoiceDotState = "live" | "muted" | "offline";

/**
 * The composer's VOICE dot, wired to KITT's real TTS state rather than a
 * decorative always-on light (see `/api/kitt/speak` GET, checked by both the
 * Command rail and this screen):
 *   - "offline" — the voice server isn't reachable right now. Takes priority
 *     over the user's own preference: a muted-but-available state and an
 *     offline one must never look the same.
 *   - "muted"   — reachable, but the person turned the sound off.
 *   - "live"    — reachable and on; the dot pulses green.
 */
export function deriveVoiceDotState(params: {
  available: boolean;
  enabled: boolean;
}): VoiceDotState {
  if (!params.available) return "offline";
  if (!params.enabled) return "muted";
  return "live";
}
