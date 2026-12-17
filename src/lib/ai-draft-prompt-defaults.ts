import type { InstructionMode } from "@/lib/draft-prompt";

/** What is being composed. Mirrors `AiDraftMode` in email-inbox.tsx. */
export type AiDraftComposeMode = "new" | "reply" | "forward";

/**
 * Brief mode starts empty. It used to pre-fill "Draft a warm, executive reply",
 * which let the AI write with no input at all — and it answered an invitation
 * for Arturo ("coming solo", "bringing a side"). The copy asks for his answers.
 */
const BRIEF_COPY: Record<
  AiDraftComposeMode,
  { title: string; description: string; placeholder: string }
> = {
  reply: {
    title: "Prompt reply draft",
    description:
      "Say what this reply should say: your answers and decisions. The AI writes the body from them and won't make up anything you leave out.",
    placeholder: "Example: Yes to Tuesday, coming solo, bringing a salad. Keep it warm but brief.",
  },
  forward: {
    title: "Prompt forwarding note",
    description:
      "Say who this is for and why you're sharing it. The AI writes the note from that and won't make up anything you leave out.",
    placeholder:
      "Example: For the team — this changes tomorrow's agenda, so read it before the meeting.",
  },
  new: {
    title: "Prompt email draft",
    description:
      "Say what this email should say. The AI writes the body from it and won't make up anything you leave out.",
    placeholder:
      "Example: Write a concise follow-up to Sarah confirming Thursday at 2 PM and asking for the deck.",
  },
};

/**
 * Polish's guidance does not vary by compose mode — "write it roughly, I'll keep
 * your meaning" reads the same for a reply, a forward, or a new email. That is
 * what keeps this four strings instead of six.
 */
const POLISH_COPY = {
  title: "Polish your draft",
  description:
    "Write your message roughly. The AI will keep your meaning and fix the register — it won't add anything you didn't say.",
  placeholder:
    "Example: Thanks for sharing. Much of the data isn't surprising but it's great insight for how you need to frame your work.",
};

export function aiDraftDialogCopy(
  mode: AiDraftComposeMode,
  instructionMode: InstructionMode
): { title: string; description: string; placeholder: string } {
  return instructionMode === "polish" ? POLISH_COPY : BRIEF_COPY[mode];
}
